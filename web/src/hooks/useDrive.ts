import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Drive commands to the robot (hub protocol commands, see docs/PROTOCOL.md):
 *   drive  vector2 {x, y} in -1..1: x = turn (right +), y = forward (+),
 *          already scaled by the speed limit
 *   stop   action
 *
 * While any input is non-zero, "drive" is re-sent every SEND_MS so the robot can
 * use its dead-man timeout (stop if nothing arrives for ~500 ms). On release one
 * zero command is sent. After STOP, inputs are ignored until all are released,
 * so a held key or stick can't immediately drive off again.
 */

type Vec = { x: number; y: number }
type Source = 'joystick' | 'keyboard' | 'gamepad'

const SEND_MS = 100
const DEADZONE = 0.12
const ZERO: Vec = { x: 0, y: 0 }
const SPEED_KEY = 'robot.speed'

const isZero = (v: Vec) => v.x === 0 && v.y === 0
const round = (n: number) => Math.round(n * 100) / 100

function clampVec(v: Vec): Vec {
  const len = Math.hypot(v.x, v.y)
  if (len < DEADZONE) return ZERO
  return len > 1 ? { x: v.x / len, y: v.y / len } : v
}

function readSpeed() {
  try {
    const n = Number(localStorage.getItem(SPEED_KEY))
    return n >= 0.2 && n <= 1 ? n : 0.6
  } catch {
    return 0.6
  }
}

/** Where drive commands go; RobotConnection implements it. */
export interface DriveLink {
  sendDrive(x: number, y: number): boolean
  sendStop(): boolean
}

/** `enabled: false` (a device without a drive capability) turns off keyboard and gamepad input. */
export function useDrive(link: DriveLink, ready: boolean, onStop?: () => void, enabled = true) {
  const inputs = useRef<Record<Source, Vec>>({ joystick: ZERO, keyboard: ZERO, gamepad: ZERO })
  const latched = useRef(false) // set by STOP until every input is released
  const lastSent = useRef<Vec>(ZERO)
  const [speed, setSpeedState] = useState(readSpeed)
  const speedRef = useRef(speed)
  const [command, setCommand] = useState<Vec>(ZERO)

  const setSpeed = useCallback((s: number) => {
    speedRef.current = s
    setSpeedState(s)
    try {
      localStorage.setItem(SPEED_KEY, String(s))
    } catch {
      /* ignore */
    }
  }, [])

  const current = useCallback((): Vec => {
    const { joystick, gamepad, keyboard } = inputs.current
    if (latched.current) {
      if (isZero(joystick) && isZero(gamepad) && isZero(keyboard)) latched.current = false
      return ZERO
    }
    const v = !isZero(joystick) ? joystick : !isZero(gamepad) ? gamepad : keyboard
    const s = speedRef.current
    return { x: round(v.x * s), y: round(v.y * s) }
  }, [])

  const flush = useCallback(
    (force = false) => {
      const v = ready ? current() : ZERO
      const prev = lastSent.current
      if (ready && (!isZero(v) || !isZero(prev) || force)) {
        link.sendDrive(v.x, v.y)
      }
      lastSent.current = v
      setCommand((c) => (c.x === v.x && c.y === v.y ? c : v))
    },
    [current, ready, link],
  )

  const setInput = useCallback(
    (source: Source, v: Vec) => {
      const next = clampVec(v)
      const prev = inputs.current[source]
      if (prev.x === next.x && prev.y === next.y) return
      inputs.current[source] = next
      flush()
    },
    [flush],
  )

  const stop = useCallback(() => {
    latched.current = true
    inputs.current = { joystick: ZERO, keyboard: ZERO, gamepad: ZERO }
    lastSent.current = ZERO
    setCommand(ZERO)
    link.sendStop()
    navigator.vibrate?.(60)
    onStop?.()
  }, [link, onStop])

  // Keep-alive while moving (dead-man) — re-send at a fixed rate.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (!isZero(lastSent.current) || !isZero(current())) flush()
    }, SEND_MS)
    return () => clearInterval(t)
  }, [flush, current])

  // Losing the channel means the robot should already be stopping; reset our side.
  useEffect(() => {
    if (!ready) {
      inputs.current = { joystick: ZERO, keyboard: ZERO, gamepad: ZERO }
      lastSent.current = ZERO
      setCommand(ZERO)
    }
  }, [ready])

  // Keyboard: WASD / arrows to drive, Space or Escape to stop.
  useEffect(() => {
    if (!enabled) return
    const keys = new Set<string>()
    const map: Record<string, keyof typeof dirs> = {
      KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
      KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
    }
    const dirs = { up: 0, down: 0, left: 0, right: 0 }
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement

    const update = () => {
      for (const k of Object.keys(dirs) as (keyof typeof dirs)[]) dirs[k] = 0
      keys.forEach((code) => (dirs[map[code]] = 1))
      setInput('keyboard', { x: dirs.right - dirs.left, y: dirs.up - dirs.down })
    }
    const down = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.code === 'Space' || e.code === 'Escape') {
        e.preventDefault()
        if (!e.repeat) stop()
        return
      }
      if (map[e.code]) {
        e.preventDefault()
        keys.add(e.code)
        update()
      }
    }
    const up = (e: KeyboardEvent) => {
      if (keys.delete(e.code)) update()
    }
    const clear = () => {
      keys.clear()
      update()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', clear)
    }
  }, [setInput, stop, enabled])

  // Gamepad: left stick drives, B / Circle (button 1) stops.
  const [gamepad, setGamepad] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let raf = 0
    let stopWasDown = false
    const loop = () => {
      const pad = navigator.getGamepads?.().find((p) => p?.connected)
      if (pad) {
        setInput('gamepad', { x: pad.axes[0] ?? 0, y: -(pad.axes[1] ?? 0) })
        const stopDown = pad.buttons[1]?.pressed ?? false
        if (stopDown && !stopWasDown) stop()
        stopWasDown = stopDown
        raf = requestAnimationFrame(loop)
      } else {
        setInput('gamepad', ZERO)
        setGamepad(false)
      }
    }
    const onConnect = () => {
      setGamepad(true)
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(loop)
    }
    window.addEventListener('gamepadconnected', onConnect)
    if (navigator.getGamepads?.().some((p) => p?.connected)) onConnect()
    return () => {
      window.removeEventListener('gamepadconnected', onConnect)
      cancelAnimationFrame(raf)
    }
  }, [setInput, stop, enabled])

  const setJoystick = useCallback((v: Vec) => setInput('joystick', v), [setInput])

  return { command, setJoystick, stop, speed, setSpeed, gamepad }
}
