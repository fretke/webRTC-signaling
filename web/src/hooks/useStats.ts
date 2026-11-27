import { useEffect, useState } from 'react'

export type Quality = 'good' | 'fair' | 'poor'

export interface StreamStats {
  fps: number | null
  kbps: number | null
  rttMs: number | null
  width: number | null
  height: number | null
  packetsLost: number | null
  /** Share of packets lost over the last poll interval, 0–100. */
  lossPct: number | null
  jitterMs: number | null
  /** No new frames decoded for STALL_MS although the peer is still connected. */
  stalled: boolean
  quality: Quality | null
}

const EMPTY: StreamStats = {
  fps: null,
  kbps: null,
  rttMs: null,
  width: null,
  height: null,
  packetsLost: null,
  lossPct: null,
  jitterMs: null,
  stalled: false,
  quality: null,
}

const POLL_MS = 500
const STALL_MS = 2000

function rate(s: Omit<StreamStats, 'quality'>): Quality | null {
  if (s.fps == null) return null
  const rtt = s.rttMs ?? 0
  const loss = s.lossPct ?? 0
  if (s.stalled || s.fps < 12 || rtt > 250 || loss > 5) return 'poor'
  if (s.fps < 24 || rtt > 100 || loss > 1) return 'fair'
  return 'good'
}

/** Polls RTCPeerConnection.getStats() for the incoming video while `enabled`. */
export function useStats(pc: RTCPeerConnection | null, enabled: boolean): StreamStats {
  const [stats, setStats] = useState<StreamStats>(EMPTY)

  useEffect(() => {
    if (!pc || !enabled) {
      setStats(EMPTY)
      return
    }
    let prev: { bytes: number; ts: number; lost: number; recv: number } | null = null
    let lastFrames = -1
    let lastFrameChange = performance.now()
    let cancelled = false

    const poll = async () => {
      const report = await pc.getStats().catch(() => null)
      if (!report || cancelled) return
      const next: Omit<StreamStats, 'quality'> = { ...EMPTY }
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          next.fps = s.framesPerSecond ?? 0
          next.width = s.frameWidth ?? null
          next.height = s.frameHeight ?? null
          next.packetsLost = s.packetsLost ?? null
          next.jitterMs = s.jitter != null ? s.jitter * 1000 : null

          const lost = s.packetsLost ?? 0
          const recv = s.packetsReceived ?? 0
          if (prev && s.timestamp > prev.ts) {
            next.kbps = ((s.bytesReceived - prev.bytes) * 8) / (s.timestamp - prev.ts)
            const dLost = Math.max(0, lost - prev.lost)
            const dTotal = dLost + Math.max(0, recv - prev.recv)
            next.lossPct = dTotal > 0 ? (dLost / dTotal) * 100 : 0
          }
          prev = { bytes: s.bytesReceived, ts: s.timestamp, lost, recv }

          const frames = s.framesDecoded ?? 0
          if (frames !== lastFrames) {
            lastFrames = frames
            lastFrameChange = performance.now()
          }
          next.stalled = performance.now() - lastFrameChange > STALL_MS
          // framesPerSecond is absent when nothing arrives; don't show a stale number.
          if (next.stalled) next.fps = 0
        } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
          if (s.currentRoundTripTime != null) next.rttMs = s.currentRoundTripTime * 1000
        }
      })
      setStats({ ...next, quality: rate(next) })
    }

    void poll()
    const timer = window.setInterval(poll, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [pc, enabled])

  return stats
}
