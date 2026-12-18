import { useEffect, useRef, useState } from 'react'
import type { EnumOption } from '../../../shared/protocol'

/** "High (720p)" -> "High": the part before any parenthesis, short enough for the top bar. */
function shortLabel(option: EnumOption | undefined) {
  if (!option) return 'Quality'
  return (option.label ?? option.value).split(' (')[0]
}

interface Props {
  options: EnumOption[]
  value: string | null
  switching: boolean
  disabled: boolean
  onSelect: (value: string) => void
}

/** Top-bar button showing the current video quality; opens a menu of the presets. */
export function QualityMenu({ options, value, switching, disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="quality" ref={rootRef}>
      <button
        className={`icon-btn quality__btn ${open ? 'icon-btn--on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Video quality: ${current?.label ?? 'unknown'}`}
        title="Video quality (applies to every viewer)"
      >
        {switching && <span className="quality__spin" aria-hidden />}
        {shortLabel(current)}
      </button>
      {open && (
        <div className="quality__menu glass" role="menu" aria-label="Video quality">
          <p className="quality__note">Applies to everyone watching</p>
          {options.map((o) => (
            <button
              key={o.value}
              role="menuitemradio"
              aria-checked={o.value === value}
              className={`quality__item ${o.value === value ? 'quality__item--on' : ''}`}
              onClick={() => {
                onSelect(o.value)
                setOpen(false)
              }}
            >
              <span className="quality__check" aria-hidden>
                {o.value === value ? '✓' : ''}
              </span>
              {o.label ?? o.value}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
