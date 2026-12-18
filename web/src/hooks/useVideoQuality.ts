import { useEffect, useRef, useState } from 'react'
import type { DeviceView, EnumCapability } from '../../../shared/protocol'
import { useCapabilityCommand } from './useHub'

export const QUALITY_CAP = 'video_quality'
/** After the device reports a new quality, its encoder restarts; expect a short freeze this long. */
const SWITCH_MS = 3000

/**
 * The camera's quality preset (`video_quality`, a writable enum). Sent through the hub so it is
 * acked and every viewer's UI follows the device's state; one encoder feeds all viewers, so the
 * choice applies to everyone. `switching` is true while the command is in flight and for a few
 * seconds after the device reports the change, while the encoder restarts.
 */
export function useVideoQuality(view: DeviceView) {
  const cap = view.device.capabilities.find(
    (c): c is EnumCapability => c.id === QUALITY_CAP && c.type === 'enum' && c.writable !== false,
  )
  const { send, pendingValue, error } = useCapabilityCommand(view.device.id, QUALITY_CAP)
  const reported = typeof view.state[QUALITY_CAP] === 'string' ? (view.state[QUALITY_CAP] as string) : null

  const [restarting, setRestarting] = useState(false)
  const previous = useRef(reported)
  useEffect(() => {
    const before = previous.current
    previous.current = reported
    if (before === null || reported === null || before === reported) return
    setRestarting(true)
    const t = window.setTimeout(() => setRestarting(false), SWITCH_MS)
    return () => clearTimeout(t)
  }, [reported])

  const value = (pendingValue as string | undefined) ?? reported
  return {
    available: cap !== undefined,
    options: cap?.options ?? [],
    value,
    switching: pendingValue !== undefined || restarting,
    error,
    setQuality: (v: string) => {
      if (v !== value) void send(v)
    },
  }
}
