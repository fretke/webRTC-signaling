import type { Toast } from '../hooks/useToasts'

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast--${t.tone}`}>
          <span className="toast__dot" />
          {t.text}
        </div>
      ))}
    </div>
  )
}
