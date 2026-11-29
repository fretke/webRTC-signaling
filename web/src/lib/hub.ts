// One hub connection for the whole app (docs/PROTOCOL.md §6, §7), independent of React.
// Keeps the device list, live state and recent events; sends commands; routes stream signaling.
// Works as an external store for useSyncExternalStore.

import type {
  AckMessage,
  ClientCommandMessage,
  ClientToHub,
  DeviceEvent,
  DeviceView,
  HubToClient,
  SignalData,
} from '../../../shared/protocol'

export type HubConnection = 'connecting' | 'open' | 'closed'

export interface HubSnapshot {
  connection: HubConnection
  clientId: string | null
  /** Online first, then by name. */
  devices: DeviceView[]
  /** Most recent last, at most MAX_EVENTS per device. */
  events: Readonly<Record<string, DeviceEvent[]>>
}

export interface StreamHandlers {
  onSignal(data: SignalData): void
  onClose(reason: string): void
}

export type CommandInput = Omit<ClientCommandMessage, 'type' | 'id'>

const RETRY_MS = 2000
const REQUEST_TIMEOUT_MS = 10_000
const MAX_EVENTS = 50

function hubUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/ws/client`
}

const failedAck = (id: string, code: string, message: string): AckMessage => ({
  type: 'ack', id, ok: false, error: { code, message },
})

export class HubClient {
  private ws: WebSocket | null = null
  private retryTimer: number | undefined
  private stopped = true
  private counter = 0

  private views = new Map<string, DeviceView>()
  private events: Record<string, DeviceEvent[]> = {}
  private requests = new Map<string, { resolve: (ack: AckMessage) => void; timer: number; stream?: StreamHandlers }>()
  private streams = new Map<string, StreamHandlers>()

  private snapshot: HubSnapshot = { connection: 'connecting', clientId: null, devices: [], events: {} }
  private listeners = new Set<() => void>()

  // --- store ---
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  getSnapshot = () => this.snapshot

  private emit(patch: Partial<HubSnapshot> = {}) {
    const devices = [...this.views.values()].sort(
      (a, b) => Number(b.online) - Number(a.online) || a.device.name.localeCompare(b.device.name),
    )
    this.snapshot = { ...this.snapshot, devices, events: this.events, ...patch }
    this.listeners.forEach((fn) => fn())
  }

  device(id: string): DeviceView | undefined {
    return this.views.get(id)
  }

  // --- lifecycle ---
  start() {
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retryTimer)
    if (this.ws) {
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
    this.dropSession()
  }

  private connect() {
    this.emit({ connection: 'connecting' })
    const ws = new WebSocket(hubUrl())
    this.ws = ws
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      this.dropSession()
      this.emit({ connection: 'closed', clientId: null })
      if (!this.stopped) this.retryTimer = window.setTimeout(() => this.connect(), RETRY_MS)
    }
    ws.onmessage = (ev) => {
      let msg: HubToClient
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      this.handle(msg)
    }
  }

  /** Fails everything tied to the current hub session. */
  private dropSession() {
    for (const [id, req] of this.requests) {
      clearTimeout(req.timer)
      req.resolve(failedAck(id, 'offline', 'hub connection lost'))
    }
    this.requests.clear()
    const streams = [...this.streams.values()]
    this.streams.clear()
    streams.forEach((s) => s.onClose('hub-disconnected'))
  }

  // --- sending ---
  private send(payload: ClientToHub): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(payload))
    return true
  }

  private request(payload: ClientToHub & { id: string }, stream?: StreamHandlers): Promise<AckMessage> {
    return new Promise((resolve) => {
      if (!this.send(payload)) return resolve(failedAck(payload.id, 'offline', 'not connected to the hub'))
      const timer = window.setTimeout(() => {
        this.requests.delete(payload.id)
        resolve(failedAck(payload.id, 'timeout', 'no answer from the hub'))
      }, REQUEST_TIMEOUT_MS)
      this.requests.set(payload.id, { resolve, timer, stream })
    })
  }

  private nextId(prefix: string) {
    this.counter += 1
    return `${prefix}${this.counter}`
  }

  /** Fire-and-forget command (no ack), e.g. continuous vector2 input. */
  sendCommand(cmd: CommandInput): boolean {
    return this.send({ type: 'command', ...cmd })
  }

  /** Command with an ack; never rejects, failures come back as `ok: false`. */
  command(cmd: CommandInput): Promise<AckMessage> {
    return this.request({ type: 'command', id: this.nextId('cmd'), ...cmd })
  }

  /** Opens a stream; `handlers` receive the device's signaling once the ack arrives. */
  async openStream(deviceId: string, cap: string, handlers: StreamHandlers): Promise<AckMessage> {
    return this.request({ type: 'stream-open', id: this.nextId('open'), device_id: deviceId, cap }, handlers)
  }

  signal(sid: string, data: SignalData) {
    if (this.streams.has(sid)) this.send({ type: 'signal', sid, data })
  }

  closeStream(sid: string, reason = 'client-closed') {
    if (this.streams.delete(sid)) this.send({ type: 'stream-close', sid, reason })
  }

  // --- receiving ---
  private handle(msg: HubToClient) {
    switch (msg.type) {
      case 'welcome':
        this.emit({ connection: 'open', clientId: msg.client })
        break
      case 'devices':
        this.views = new Map(msg.devices.map((d) => [d.device.id, d]))
        this.emit()
        break
      case 'device-online': {
        const { device, online, boot, seq, state, last_seen } = msg
        this.views.set(device.id, { device, online, boot, seq, state, last_seen })
        this.emit()
        break
      }
      case 'device-offline': {
        const view = this.views.get(msg.device_id)
        if (view) this.views.set(msg.device_id, { ...view, online: false, last_seen: msg.ts })
        this.emit()
        break
      }
      case 'state': {
        const view = this.views.get(msg.device_id)
        if (!view) break
        // Ordering rules (§5.5): within one boot, only newer seqs apply.
        if (view.boot === msg.boot && msg.seq <= view.seq) break
        if (view.boot !== msg.boot && !msg.full) break
        const state = msg.full ? msg.values : { ...view.state, ...msg.values }
        this.views.set(msg.device_id, { ...view, boot: msg.boot, seq: msg.seq, state, last_seen: msg.ts })
        this.emit()
        break
      }
      case 'event': {
        const event: DeviceEvent = { level: msg.level, message: msg.message, cap: msg.cap, code: msg.code, ts: msg.ts }
        const list = [...(this.events[msg.device_id] ?? []), event].slice(-MAX_EVENTS)
        this.events = { ...this.events, [msg.device_id]: list }
        this.emit()
        break
      }
      case 'ack': {
        const req = this.requests.get(msg.id)
        if (!req) break
        this.requests.delete(msg.id)
        clearTimeout(req.timer)
        if (req.stream && msg.ok && msg.sid) this.streams.set(msg.sid, req.stream)
        req.resolve(msg)
        break
      }
      case 'signal':
        this.streams.get(msg.sid)?.onSignal(msg.data)
        break
      case 'stream-close': {
        const handlers = this.streams.get(msg.sid)
        this.streams.delete(msg.sid)
        handlers?.onClose(msg.reason ?? 'closed')
        break
      }
      case 'error':
        console.warn('hub error:', msg.code, msg.message)
        break
    }
  }
}
