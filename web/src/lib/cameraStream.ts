// A WebRTC video stream from one device's `video` capability, over the shared hub connection
// (docs/PROTOCOL.md §7). Opens when the device is online, retries when the stream drops, and
// exposes the device's "control" data channel for low-latency commands (§7.3).
// Framework-free; works as an external store for useSyncExternalStore.

import type { ClientCommandMessage, CommandValue, SignalData } from '../../../shared/protocol'
import type { HubClient } from './hub'

export type ConnectionStatus =
  | 'signaling' // connecting to the hub
  | 'searching' // waiting for the hub's device list
  | 'offline' // hub reachable, device not connected
  | 'connecting' // WebRTC negotiation with the device
  | 'live'
  | 'reconnecting' // stream lost, retrying
  | 'error'

export interface StreamSnapshot {
  status: ConnectionStatus
  stream: MediaStream | null
  pc: RTCPeerConnection | null
  /** The device is online, so control commands can be sent. */
  controlReady: boolean
}

type ChannelCommand = Omit<ClientCommandMessage, 'device_id' | 'type'>

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
const RETRY_MS = 3000

export class CameraStream {
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private sid: string | null = null
  private opening = false
  private generation = 0
  private pendingCandidates: RTCIceCandidateInit[] = []
  private retryTimer: number | undefined
  private unsubscribe: (() => void) | null = null
  private driveSeq = 0

  private snapshot: StreamSnapshot = { status: 'signaling', stream: null, pc: null, controlReady: false }
  private listeners = new Set<() => void>()

  private readonly hub: HubClient
  readonly deviceId: string
  readonly cap: string

  constructor(hub: HubClient, deviceId: string, cap: string) {
    this.hub = hub
    this.deviceId = deviceId
    this.cap = cap
  }

  // --- store ---
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  getSnapshot = () => this.snapshot

  private update(patch: Partial<StreamSnapshot>) {
    const keys = Object.keys(patch) as (keyof StreamSnapshot)[]
    if (keys.every((k) => patch[k] === this.snapshot[k])) return
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach((fn) => fn())
  }

  private get deviceOnline() {
    return this.hub.device(this.deviceId)?.online === true
  }

  // --- lifecycle ---
  start() {
    if (this.unsubscribe) return
    this.unsubscribe = this.hub.subscribe(() => this.evaluate())
    this.evaluate()
  }

  stop() {
    this.unsubscribe?.()
    this.unsubscribe = null
    clearTimeout(this.retryTimer)
    this.teardown()
  }

  /** Re-open the stream from scratch (e.g. after a video stall). */
  reconnect() {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.teardown()
    this.evaluate()
  }

  /** Reacts to hub and device changes; idempotent. */
  private evaluate() {
    const hub = this.hub.getSnapshot()
    const online = this.deviceOnline
    this.update({ controlReady: online && hub.connection === 'open' })

    if (hub.connection !== 'open') {
      this.teardown()
      this.update({ status: 'signaling' })
      return
    }
    if (!online) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
      this.teardown()
      this.update({ status: this.hub.device(this.deviceId) ? 'offline' : 'searching' })
      return
    }
    if (!this.sid && !this.opening && this.retryTimer === undefined) void this.open()
  }

  private async open() {
    this.opening = true
    const generation = ++this.generation
    this.update({ status: 'connecting' })
    const ack = await this.hub.openStream(this.deviceId, this.cap, {
      onSignal: (data) => void this.handleSignal(generation, data),
      onClose: () => {
        if (generation !== this.generation) return
        this.sid = null
        this.closePeer()
        this.scheduleRetry()
      },
    })
    this.opening = false
    if (generation !== this.generation) {
      if (ack.ok && ack.sid) this.hub.closeStream(ack.sid, 'superseded')
      return
    }
    if (ack.ok && ack.sid) {
      this.sid = ack.sid
    } else {
      console.warn('stream-open failed:', ack.error)
      this.scheduleRetry()
    }
  }

  private scheduleRetry() {
    if (!this.unsubscribe) return
    this.update({ status: 'reconnecting' })
    clearTimeout(this.retryTimer)
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined
      this.evaluate()
    }, RETRY_MS)
  }

  /** Closes the stream at the hub and the peer connection. */
  private teardown() {
    this.generation += 1
    this.opening = false
    if (this.sid) {
      this.hub.closeStream(this.sid)
      this.sid = null
    }
    this.closePeer()
  }

  private closePeer() {
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
      this.pc.onicecandidate = null
      this.pc.close()
      this.pc = null
    }
    this.channel = null
    this.pendingCandidates = []
    this.update({ stream: null, pc: null })
  }

  // --- commands ---

  /** Continuous drive command (vector2): fire-and-forget, ordered by seq (§5.5). */
  sendDrive(x: number, y: number): boolean {
    this.driveSeq += 1
    return this.sendCommand({ cap: 'drive', value: { x, y }, seq: this.driveSeq })
  }

  /** Stop goes over every available path: it is idempotent and must not get lost. */
  sendStop(): boolean {
    const viaChannel = this.sendOnChannel({ cap: 'stop' })
    const viaHub = this.hub.sendCommand({ device_id: this.deviceId, cap: 'stop' })
    return viaChannel || viaHub
  }

  /** Fire-and-forget value for any capability (e.g. a range), over the fastest path. */
  sendValue(cap: string, value: CommandValue): boolean {
    return this.sendCommand({ cap, value })
  }

  // Prefers the stream's low-latency control channel; falls back to the hub (§7.3).
  private sendCommand(cmd: ChannelCommand): boolean {
    return this.sendOnChannel(cmd) || this.hub.sendCommand({ device_id: this.deviceId, ...cmd })
  }

  private sendOnChannel(cmd: ChannelCommand): boolean {
    if (this.channel?.readyState !== 'open') return false
    this.channel.send(JSON.stringify({ type: 'command', ...cmd }))
    return true
  }

  // --- WebRTC ---
  private async handleSignal(generation: number, data: SignalData) {
    if (generation !== this.generation) return
    if (data.type === 'offer') await this.handleOffer(generation, data.sdp)
    else if (data.type === 'candidate') await this.addCandidate({ candidate: data.candidate, sdpMid: data.sdp_mid })
  }

  private async handleOffer(generation: number, sdp: string) {
    this.closePeer()
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.pc = pc
    const signal = (data: SignalData) => {
      if (this.sid && generation === this.generation) this.hub.signal(this.sid, data)
    }

    pc.ontrack = (e) => {
      this.update({ stream: e.streams[0] ?? new MediaStream([e.track]) })
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) signal({ type: 'candidate', candidate: e.candidate.candidate, sdp_mid: e.candidate.sdpMid ?? undefined })
    }
    pc.ondatachannel = (e) => {
      if (e.channel.label !== 'control') return
      const ch = e.channel
      this.channel = ch
      ch.onclose = () => {
        if (this.channel === ch) this.channel = null
      }
      ch.onmessage = (m) => console.debug(`${this.deviceId}:`, m.data)
    }
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState
      if (state === 'connected') {
        this.update({ status: 'live' })
      } else if (state === 'failed' || state === 'disconnected') {
        this.update({ status: 'reconnecting' })
        clearTimeout(this.retryTimer)
        // "disconnected" often recovers on its own; only re-open if it hasn't.
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined
          if (this.pc === pc && pc.connectionState !== 'connected') this.reconnect()
        }, RETRY_MS)
      }
    }
    this.update({ pc })

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp })
      for (const c of this.pendingCandidates) await pc.addIceCandidate(c).catch(console.warn)
      this.pendingCandidates = []
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      signal({ type: 'answer', sdp: answer.sdp ?? '' })
    } catch (err) {
      console.error('Error handling offer:', err)
      this.update({ status: 'error' })
    }
  }

  private async addCandidate(candidate: RTCIceCandidateInit) {
    if (this.pc?.remoteDescription) await this.pc.addIceCandidate(candidate).catch(console.warn)
    else this.pendingCandidates.push(candidate)
  }
}
