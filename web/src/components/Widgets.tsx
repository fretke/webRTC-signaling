// Generic controls for each capability type (docs/PROTOCOL.md §4). Used for any device that
// has no custom view.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  ActionCapability,
  Capability,
  ColorCapability,
  EnumCapability,
  RangeCapability,
  SensorCapability,
  StateValue,
  ToggleCapability,
  Vector2Capability,
  VideoCapability,
} from '../../../shared/protocol'
import { useCameraStream, useCapabilityCommand, useHub } from '../hooks/useHub'
import { capLabel, capSummary, formatValue, isKnownCapability } from '../lib/devices'
import { STATUS_TEXT } from '../lib/status'
import { Joystick } from './Joystick'

interface WidgetProps<C> {
  deviceId: string
  cap: C
  value: StateValue | undefined
  online: boolean
}

export function CapabilityWidget({ deviceId, cap, value, online }: WidgetProps<Capability>) {
  const props = { deviceId, value, online }
  let body: ReactNode
  if (!isKnownCapability(cap)) {
    body = <p className="dim">This UI doesn't know the “{cap.type}” capability type yet.</p>
  } else {
    switch (cap.type) {
      case 'action':
        body = <ActionWidget cap={cap} {...props} />
        break
      case 'toggle':
        body = <ToggleWidget cap={cap} {...props} />
        break
      case 'range':
        body = <RangeWidget cap={cap} {...props} />
        break
      case 'enum':
        body = <EnumWidget cap={cap} {...props} />
        break
      case 'color':
        body = <ColorWidget cap={cap} {...props} />
        break
      case 'vector2':
        body = <Vector2Widget cap={cap} {...props} />
        break
      case 'sensor':
        body = <SensorWidget cap={cap} {...props} />
        break
      case 'video':
        body = <VideoWidget cap={cap} {...props} />
        break
    }
  }
  const summary = isKnownCapability(cap) ? capSummary(cap) : ''
  return (
    <section className={`widget widget--${cap.type}`}>
      <header className="widget__head">
        <h3>{capLabel(cap)}</h3>
        <span className="widget__type">{cap.type}</span>
      </header>
      {body}
      {summary && <p className="widget__foot">{summary}</p>}
    </section>
  )
}

function CommandError({ error }: { error: string | null }) {
  return error ? <p className="widget__error">{error}</p> : null
}

function ActionWidget({ deviceId, cap, online }: WidgetProps<ActionCapability>) {
  const { send, busy, error } = useCapabilityCommand(deviceId, cap.id)
  const [done, setDone] = useState(false)
  const isStop = cap.id === 'stop'
  const run = async () => {
    if (cap.confirm && !window.confirm(`${capLabel(cap)}?`)) return
    const ack = await send()
    if (ack.ok) {
      setDone(true)
      window.setTimeout(() => setDone(false), 1200)
    }
  }
  return (
    <>
      <button className={`btn ${isStop ? 'btn--danger' : ''}`} disabled={!online || busy} onClick={() => void run()}>
        {busy ? 'Sending…' : done ? 'Done ✓' : capLabel(cap)}
      </button>
      <CommandError error={error} />
    </>
  )
}

function ToggleWidget({ deviceId, cap, value, online }: WidgetProps<ToggleCapability>) {
  const { send, pendingValue, busy, error } = useCapabilityCommand(deviceId, cap.id)
  const writable = cap.writable !== false
  const on = (pendingValue ?? value) === true
  return (
    <>
      <button
        className={`switch ${on ? 'switch--on' : ''} ${busy ? 'switch--busy' : ''}`}
        role="switch"
        aria-checked={on}
        disabled={!online || !writable}
        onClick={() => void send(!on)}
      >
        <span className="switch__knob" />
        <span className="switch__text">{value === undefined && pendingValue === undefined ? 'Unknown' : on ? 'On' : 'Off'}</span>
      </button>
      <CommandError error={error} />
    </>
  )
}

function RangeWidget({ deviceId, cap, value, online }: WidgetProps<RangeCapability>) {
  const { send, pendingValue, busy, error } = useCapabilityCommand(deviceId, cap.id)
  const [drag, setDrag] = useState<number | null>(null)
  const commitTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(commitTimer.current), [])

  const current = drag ?? (typeof pendingValue === 'number' ? pendingValue : typeof value === 'number' ? value : null)
  const pct = current === null ? 0 : ((current - cap.min) / (cap.max - cap.min)) * 100

  if (cap.writable === false) {
    return (
      <div className="meter">
        <div className="meter__value">{formatValue(cap, value)}</div>
        <div className="meter__bar">
          <span style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
        </div>
      </div>
    )
  }

  // Commit shortly after the last change, so dragging sends one command, not dozens.
  const onInput = (n: number) => {
    setDrag(n)
    clearTimeout(commitTimer.current)
    commitTimer.current = window.setTimeout(() => {
      setDrag(null)
      void send(n)
    }, 250)
  }

  return (
    <>
      <div className="meter__value">
        {current === null ? '—' : formatValue(cap, current)}
        {busy && <span className="dim"> · sending</span>}
      </div>
      <input
        className="range"
        type="range"
        min={cap.min}
        max={cap.max}
        step={cap.step ?? 'any'}
        value={current ?? cap.min}
        disabled={!online}
        onChange={(e) => onInput(Number(e.target.value))}
      />
      <CommandError error={error} />
    </>
  )
}

function EnumWidget({ deviceId, cap, value, online }: WidgetProps<EnumCapability>) {
  const { send, pendingValue, error } = useCapabilityCommand(deviceId, cap.id)
  const current = pendingValue ?? value
  if (cap.writable === false) return <div className="meter__value">{formatValue(cap, value)}</div>
  return (
    <>
      <div className="segmented" role="radiogroup" aria-label={capLabel(cap)}>
        {cap.options.map((o) => (
          <button
            key={o.value}
            role="radio"
            aria-checked={current === o.value}
            className={current === o.value ? 'on' : ''}
            disabled={!online}
            onClick={() => void send(o.value)}
          >
            {o.label ?? o.value}
          </button>
        ))}
      </div>
      <CommandError error={error} />
    </>
  )
}

const COLOR_PRESETS = ['#ffffff', '#ffb46b', '#ff0000', '#ff7f00', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#8000ff', '#ff00aa']
const HEX = /^#[0-9a-f]{6}$/i

/** Native color picker plus preset swatches; dragging in the picker commits once it settles. */
function ColorWidget({ deviceId, cap, value, online }: WidgetProps<ColorCapability>) {
  const { send, pendingValue, busy, error } = useCapabilityCommand(deviceId, cap.id)
  const [drag, setDrag] = useState<string | null>(null)
  const commitTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(commitTimer.current), [])

  const known = typeof pendingValue === 'string' ? pendingValue : typeof value === 'string' ? value : null
  const current = (drag ?? known)?.toLowerCase() ?? null

  if (cap.writable === false) {
    return (
      <div className="color-pick">
        <span className="swatch swatch--big" style={{ background: current ?? 'transparent' }} />
        <span className="num">{current ?? 'â€”'}</span>
      </div>
    )
  }

  const onInput = (hex: string) => {
    setDrag(hex)
    clearTimeout(commitTimer.current)
    commitTimer.current = window.setTimeout(() => {
      setDrag(null)
      void send(hex)
    }, 250)
  }
  const pick = (hex: string) => {
    clearTimeout(commitTimer.current)
    setDrag(null)
    void send(hex)
  }

  return (
    <>
      <div className="color-pick">
        <input
          type="color"
          className="color-pick__input"
          aria-label={capLabel(cap)}
          value={current && HEX.test(current) ? current : '#000000'}
          disabled={!online}
          onChange={(e) => onInput(e.target.value)}
        />
        <span className="num">
          {current ?? 'â€”'}
          {busy && <span className="dim"> Â· sending</span>}
        </span>
      </div>
      <div className="swatches" role="group" aria-label={`${capLabel(cap)} presets`}>
        {COLOR_PRESETS.map((hex) => (
          <button
            key={hex}
            className={`swatch-btn ${current === hex ? 'on' : ''}`}
            style={{ background: hex }}
            title={hex}
            aria-label={hex}
            disabled={!online}
            onClick={() => pick(hex)}
          />
        ))}
      </div>
      <CommandError error={error} />
    </>
  )
}

function SensorWidget({ cap, value }: WidgetProps<SensorCapability>) {
  if (cap.value_type === 'bool' && typeof value === 'boolean') {
    return <span className={`badge ${value ? 'badge--on' : ''}`}>{value ? 'Yes' : 'No'}</span>
  }
  return <div className="sensor">{formatValue(cap, value)}</div>
}

/** Continuous input: resend while held (rate_ms) with an increasing seq; one zero on release. */
function Vector2Widget({ deviceId, cap, online }: WidgetProps<Vector2Capability>) {
  const hub = useHub()
  const current = useRef({ x: 0, y: 0 })
  const seq = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  const [shown, setShown] = useState({ x: 0, y: 0 })

  const sendNow = () => {
    seq.current += 1
    hub.sendCommand({ device_id: deviceId, cap: cap.id, value: current.current, seq: seq.current })
  }

  useEffect(
    () => () => {
      clearInterval(timer.current)
      if (current.current.x !== 0 || current.current.y !== 0) {
        current.current = { x: 0, y: 0 }
        seq.current += 1
        hub.sendCommand({ device_id: deviceId, cap: cap.id, value: { x: 0, y: 0 }, seq: seq.current })
      }
    },
    [hub, deviceId, cap.id],
  )

  const onChange = (v: { x: number; y: number }) => {
    const next = { x: Math.round(v.x * 100) / 100, y: Math.round(v.y * 100) / 100 }
    const wasZero = current.current.x === 0 && current.current.y === 0
    const isZero = next.x === 0 && next.y === 0
    current.current = next
    setShown(next)
    if (isZero) {
      clearInterval(timer.current)
      timer.current = undefined
      sendNow()
    } else if (wasZero) {
      sendNow()
      timer.current = window.setInterval(sendNow, cap.rate_ms ?? 100)
    }
  }

  return (
    <div className="vector">
      <Joystick onChange={onChange} disabled={!online} />
      <p className="dim num">
        x {shown.x.toFixed(2)} · y {shown.y.toFixed(2)}
      </p>
    </div>
  )
}

function VideoWidget({ deviceId, cap, online }: WidgetProps<VideoCapability>) {
  const { status, stream, conn } = useCameraStream(deviceId, cap.id)
  const videoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])
  const live = status === 'live'
  return (
    <div className="video-box">
      <video ref={videoRef} autoPlay playsInline muted className={live ? 'on' : ''} />
      {!live && (
        <div className="video-box__overlay">
          <span>{online ? STATUS_TEXT[status] : 'Offline'}</span>
          {online && (
            <button className="btn btn--small" onClick={() => conn.reconnect()}>
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )
}
