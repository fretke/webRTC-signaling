import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceView, RangeCapability } from '../../../shared/protocol'

/**
 * Camera pan for the robot view: the device's `camera_pan` range capability (degrees,
 * negative = left). Values go out fire-and-forget over the fastest path (the stream's control
 * channel, else the hub), throttled to one per SEND_MS while dragging, with the final value
 * always sent. The shown angle is the local target while the user is moving it, then whatever
 * the device reports in its state.
 *
 * Keys: Q / E pan left / right by KEY_STEP (held keys repeat), R re-centers.
 */

export const PAN_CAP = 'camera_pan'
const SEND_MS = 80
const KEY_STEP = 10
const SETTLE_MS = 1000 // show the local target this long after the last send

/** Where pan values go; CameraStream implements it. */
export interface PanLink {
  sendValue(cap: string, value: number): boolean
}

export function usePan(view: DeviceView, link: PanLink, ready: boolean) {
  const cap = view.device.capabilities.find(
    (c): c is RangeCapability => c.id === PAN_CAP && c.type === 'range' && c.writable !== false,
  )
  const reported = typeof view.state[PAN_CAP] === 'number' ? (view.state[PAN_CAP] as number) : null

  const [target, setTarget] = useState<number | null>(null)
  const lastSentAt = useRef(0)
  const trailing = useRef<number | undefined>(undefined)
  const settle = useRef<number | undefined>(undefined)
  const latest = useRef<number | null>(null)
  useEffect(
    () => () => {
      clearTimeout(trailing.current)
      clearTimeout(settle.current)
    },
    [],
  )

  const min = cap?.min ?? -90
  const max = cap?.max ?? 90
  const step = cap?.step ?? 1
  const angle = target ?? reported ?? 0

  const flush = useCallback(() => {
    if (latest.current === null || !ready) return
    link.sendValue(PAN_CAP, latest.current)
    lastSentAt.current = performance.now()
    clearTimeout(settle.current)
    settle.current = window.setTimeout(() => setTarget(null), SETTLE_MS)
  }, [link, ready])

  const setAngle = useCallback(
    (deg: number) => {
      if (!cap || !ready) return
      const v = Math.min(max, Math.max(min, Math.round(deg / step) * step))
      latest.current = v
      setTarget(v)
      clearTimeout(trailing.current)
      const wait = SEND_MS - (performance.now() - lastSentAt.current)
      if (wait <= 0) flush()
      else trailing.current = window.setTimeout(flush, wait)
    },
    [cap, ready, min, max, step, flush],
  )

  // Keys read the newest angle through a ref, so the listener is not re-added on every change.
  const angleRef = useRef(angle)
  angleRef.current = angle
  useEffect(() => {
    if (!cap) return
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type !== 'range')
    const down = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.code === 'KeyQ') setAngle(angleRef.current - KEY_STEP)
      else if (e.code === 'KeyE') setAngle(angleRef.current + KEY_STEP)
      else if (e.code === 'KeyR' && !e.repeat) setAngle(0)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [cap, setAngle])

  return { available: cap !== undefined, angle, min, max, step, unit: cap?.unit ?? '°', setAngle }
}
