import type { ConnectionStatus } from '../lib/robotConnection'
import type { Quality } from '../hooks/useStats'
import { STATUS_TEXT, toneOf } from '../lib/status'

const BARS: Record<Quality, number> = { good: 3, fair: 2, poor: 1 }
const QUALITY_TEXT: Record<Quality, string> = { good: 'good', fair: 'fair', poor: 'weak' }

function SignalBars({ quality }: { quality: Quality }) {
  const lit = BARS[quality]
  return (
    <span className={`bars bars--${quality}`} aria-label={`Connection ${QUALITY_TEXT[quality]}`} title={`Connection ${QUALITY_TEXT[quality]}`}>
      {[1, 2, 3].map((i) => (
        <span key={i} className={i <= lit ? 'on' : ''} />
      ))}
    </span>
  )
}

export function StatusPill({ status, quality, stalled }: { status: ConnectionStatus; quality: Quality | null; stalled?: boolean }) {
  const live = status === 'live'
  const tone = live && stalled ? 'busy' : toneOf(status)
  return (
    <div className={`pill pill--${tone}`} role="status" aria-live="polite">
      <span className="pill__dot" />
      {live && stalled ? 'Video stalled' : STATUS_TEXT[status]}
      {live && quality && <SignalBars quality={quality} />}
    </div>
  )
}
