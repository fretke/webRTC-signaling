import type { StreamStats } from '../hooks/useStats'

function bitrate(kbps: number | null) {
  if (kbps == null) return '–'
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`
}

/** One-line stream readout; tapping it opens the detailed stats. */
export function Hud({ stats, onClick, expanded }: { stats: StreamStats; onClick: () => void; expanded: boolean }) {
  const fps = stats.fps == null ? '–' : Math.round(stats.fps)
  const rtt = stats.rttMs == null ? '–' : Math.round(stats.rttMs)
  return (
    <button className={`hud hud--${stats.quality ?? 'none'}`} onClick={onClick} aria-expanded={expanded} aria-label="Stream stats">
      {fps} fps · {bitrate(stats.kbps)} · {rtt} ms
    </button>
  )
}
