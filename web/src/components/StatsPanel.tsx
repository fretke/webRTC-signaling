import type { StreamStats } from '../hooks/useStats'

const fmt = (v: number | null, digits = 0) => (v == null ? '–' : v.toFixed(digits))

export function StatsPanel({ stats }: { stats: StreamStats }) {
  const rows: [string, string][] = [
    ['Resolution', stats.width ? `${stats.width}×${stats.height}` : '–'],
    ['Frame rate', `${fmt(stats.fps)} fps`],
    ['Bitrate', stats.kbps == null ? '–' : stats.kbps >= 1000 ? `${(stats.kbps / 1000).toFixed(2)} Mbps` : `${fmt(stats.kbps)} kbps`],
    ['Round trip', `${fmt(stats.rttMs)} ms`],
    ['Jitter', `${fmt(stats.jitterMs, 1)} ms`],
    ['Packets lost', fmt(stats.packetsLost)],
  ]
  return (
    <dl className="stats glass">
      {rows.map(([k, v]) => (
        <div key={k} className="stats__row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
