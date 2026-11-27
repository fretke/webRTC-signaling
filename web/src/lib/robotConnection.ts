// Signaling + WebRTC connection to the robot, independent of React.
// Ported from the original public/index.html: auto-connect, early ICE candidate
// queueing, and reconnects for both the signaling socket and the peer.

export type ConnectionStatus =
  | 'signaling' // connecting to the signaling server
  | 'searching' // asking the server for the robot
  | 'offline' // server reachable, robot not registered
  | 'connecting' // WebRTC negotiation with the robot
  | 'live'
  | 'reconnecting' // peer connection lost, retrying
  | 'error'

export interface ConnectionSnapshot {
  status: ConnectionStatus
  stream: MediaStream | null
  pc: RTCPeerConnection | null
  /** Data channel to the robot is open, so control commands can be sent. */
  controlReady: boolean
}

type SignalMessage =
  | { type: 'id'; id: string }
  | { type: 'robot'; id: string | null }
  | { type: 'offer'; from: string; data: RTCSessionDescriptionInit }
  | { type: 'ice'; from: string; data: RTCIceCandidateInit }
  | { type: 'peer-left'; id: string }
  | { type: 'error'; message: string }

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
const SIGNALING_RETRY_MS = 2000
const PEER_RETRY_MS = 3000

function signalingUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/ws`
}

export class RobotConnection {
  private ws: WebSocket | null = null
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private robotId: string | null = null
  private pendingCandidates: RTCIceCandidateInit[] = []
  private retryTimer: number | undefined
  private signalingTimer: number | undefined
  private stopped = true

  private snapshot: ConnectionSnapshot = { status: 'signaling', stream: null, pc: null, controlReady: false }
  private listeners = new Set<() => void>()

  // --- store interface (for useSyncExternalStore) ---
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getSnapshot = () => this.snapshot

  private update(patch: Partial<ConnectionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach((fn) => fn())
  }

  // --- lifecycle ---
  start() {
    if (!this.stopped) return
    this.stopped = false
    this.connectSignaling()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.signalingTimer)
    this.closePeer()
    if (this.ws) {
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
  }

  /** Re-call the robot, or ask the server for it again if we don't know it. */
  reconnect() {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      clearTimeout(this.signalingTimer)
      this.ws?.close()
      return
    }
    if (this.robotId) this.callRobot(this.robotId)
    else this.send({ type: 'find-robot' })
  }

  /** Send a message to the robot over the data channel (for future controls). */
  sendToRobot(data: string): boolean {
    if (this.channel?.readyState !== 'open') return false
    this.channel.send(data)
    return true
  }

  // --- signaling ---
  private send(payload: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload))
  }

  private connectSignaling() {
    this.update({ status: 'signaling' })
    const ws = new WebSocket(signalingUrl())
    this.ws = ws

    ws.onopen = () => this.update({ status: 'searching' })
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.closePeer()
      this.robotId = null
      this.update({ status: 'signaling' })
      if (!this.stopped) this.signalingTimer = window.setTimeout(() => this.connectSignaling(), SIGNALING_RETRY_MS)
    }
    ws.onmessage = (ev) => {
      let msg: SignalMessage
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      void this.handleMessage(msg)
    }
  }

  private async handleMessage(msg: SignalMessage) {
    switch (msg.type) {
      case 'id':
        this.send({ type: 'find-robot' })
        break
      case 'robot':
        if (msg.id) this.callRobot(msg.id)
        else this.update({ status: 'offline' })
        break
      case 'offer':
        if (msg.from === this.robotId) await this.handleOffer(msg.data)
        break
      case 'ice':
        if (msg.from === this.robotId) await this.addCandidate(msg.data)
        break
      case 'peer-left':
        if (msg.id === this.robotId) {
          this.closePeer()
          this.robotId = null
          this.update({ status: 'offline' })
        }
        break
    }
  }

  // --- WebRTC ---
  private callRobot(id: string) {
    clearTimeout(this.retryTimer)
    this.closePeer()
    this.robotId = id
    this.update({ status: 'connecting' })
    this.send({ type: 'connect', to: id })
  }

  private closePeer() {
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
      this.pc.close()
      this.pc = null
    }
    this.channel = null
    this.pendingCandidates = []
    if (this.snapshot.stream || this.snapshot.pc || this.snapshot.controlReady) {
      this.update({ stream: null, pc: null, controlReady: false })
    }
  }

  private async handleOffer(offer: RTCSessionDescriptionInit) {
    this.closePeer()
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.pc = pc

    pc.ontrack = (e) => {
      this.update({ stream: e.streams[0] ?? new MediaStream([e.track]) })
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ type: 'ice', to: this.robotId, data: e.candidate })
    }
    pc.ondatachannel = (e) => {
      const ch = e.channel
      this.channel = ch
      const sync = () => {
        if (this.channel === ch) this.update({ controlReady: ch.readyState === 'open' })
      }
      ch.onopen = sync
      ch.onclose = sync
      sync()
      ch.onmessage = (m) => console.debug('robot:', m.data)
    }
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState
      if (state === 'connected') {
        this.update({ status: 'live' })
      } else if (state === 'failed' || state === 'disconnected') {
        this.update({ status: 'reconnecting' })
        const id = this.robotId
        clearTimeout(this.retryTimer)
        // "disconnected" often recovers on its own; only re-call if it hasn't.
        this.retryTimer = window.setTimeout(() => {
          if (id && this.pc === pc && pc.connectionState !== 'connected') this.callRobot(id)
        }, PEER_RETRY_MS)
      }
    }
    this.update({ pc })

    try {
      await pc.setRemoteDescription(offer)
      for (const c of this.pendingCandidates) await pc.addIceCandidate(c).catch(console.warn)
      this.pendingCandidates = []
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      this.send({ type: 'answer', to: this.robotId, data: answer })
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
