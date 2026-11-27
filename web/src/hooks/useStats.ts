import { useEffect, useState } from 'react'

export interface StreamStats {
  fps: number | null
  kbps: number | null
  rttMs: number | null
  width: number | null
  height: number | null
  packetsLost: number | null
  jitterMs: number | null
}

const EMPTY: StreamStats = { fps: null, kbps: null, rttMs: null, width: null, height: null, packetsLost: null, jitterMs: null }

/** Polls RTCPeerConnection.getStats() once a second for the incoming video. */
export function useStats(pc: RTCPeerConnection | null, enabled: boolean): StreamStats {
  const [stats, setStats] = useState<StreamStats>(EMPTY)

  useEffect(() => {
    if (!pc || !enabled) {
      setStats(EMPTY)
      return
    }
    let prev: { bytes: number; ts: number } | null = null
    let cancelled = false

    const poll = async () => {
      const report = await pc.getStats().catch(() => null)
      if (!report || cancelled) return
      const next: StreamStats = { ...EMPTY }
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          next.fps = s.framesPerSecond ?? null
          next.width = s.frameWidth ?? null
          next.height = s.frameHeight ?? null
          next.packetsLost = s.packetsLost ?? null
          next.jitterMs = s.jitter != null ? s.jitter * 1000 : null
          if (prev && s.timestamp > prev.ts) {
            next.kbps = ((s.bytesReceived - prev.bytes) * 8) / (s.timestamp - prev.ts)
          }
          prev = { bytes: s.bytesReceived, ts: s.timestamp }
        } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
          if (s.currentRoundTripTime != null) next.rttMs = s.currentRoundTripTime * 1000
        }
      })
      setStats(next)
    }

    void poll()
    const timer = window.setInterval(poll, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [pc, enabled])

  return stats
}
