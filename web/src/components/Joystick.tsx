import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'

interface Props {
  onChange: (v: { x: number; y: number }) => void
  disabled?: boolean
}

/** Virtual thumb stick. Reports x (right +) and y (up +) in -1..1. */
export function Joystick({ onChange, disabled }: Props) {
  const baseRef = useRef<HTMLDivElement>(null)
  const pointer = useRef<number | null>(null)
  const [knob, setKnob] = useState({ x: 0, y: 0 })
  const [active, setActive] = useState(false)

  const move = (e: PointerEvent) => {
    const base = baseRef.current
    if (!base) return
    const r = base.getBoundingClientRect()
    const radius = r.width / 2
    let dx = (e.clientX - (r.left + radius)) / radius
    let dy = (e.clientY - (r.top + radius)) / radius
    const len = Math.hypot(dx, dy)
    if (len > 1) {
      dx /= len
      dy /= len
    }
    setKnob({ x: dx, y: dy })
    onChange({ x: dx, y: -dy })
  }

  const release = () => {
    pointer.current = null
    setActive(false)
    setKnob({ x: 0, y: 0 })
    onChange({ x: 0, y: 0 })
  }

  return (
    <div
      ref={baseRef}
      className={`joystick ${active ? 'joystick--active' : ''} ${disabled ? 'joystick--disabled' : ''}`}
      role="slider"
      aria-label="Drive joystick"
      aria-valuetext={`x ${knob.x.toFixed(1)}, y ${(-knob.y).toFixed(1)}`}
      onPointerDown={(e) => {
        if (disabled || pointer.current != null) return
        pointer.current = e.pointerId
        setActive(true)
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={(e) => e.pointerId === pointer.current && move(e)}
      onPointerUp={(e) => e.pointerId === pointer.current && release()}
      onPointerCancel={(e) => e.pointerId === pointer.current && release()}
      onLostPointerCapture={(e) => e.pointerId === pointer.current && release()}
    >
      <div className="joystick__ring" />
      <div className="joystick__cross" />
      <div className="joystick__knob" style={{ '--kx': knob.x, '--ky': knob.y } as CSSProperties} />
    </div>
  )
}
