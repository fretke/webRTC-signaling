import type { ConnectionStatus } from '../lib/robotConnection'
import { STATUS_TEXT, toneOf } from '../lib/status'

export function StatusPill({ status }: { status: ConnectionStatus }) {
  return (
    <div className={`pill pill--${toneOf(status)}`} role="status" aria-live="polite">
      <span className="pill__dot" />
      {STATUS_TEXT[status]}
    </div>
  )
}
