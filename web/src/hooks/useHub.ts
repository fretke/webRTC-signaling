import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import type { AckMessage, CommandValue, DeviceView } from '../../../shared/protocol'
import type { HubClient } from '../lib/hub'
import { CameraStream } from '../lib/cameraStream'

export const HubContext = createContext<HubClient | null>(null)

export function useHub(): HubClient {
  const hub = useContext(HubContext)
  if (!hub) throw new Error('useHub needs a HubContext provider')
  return hub
}

export function useHubSnapshot() {
  const hub = useHub()
  return useSyncExternalStore(hub.subscribe, hub.getSnapshot)
}

export function useDevice(id: string): DeviceView | undefined {
  return useHubSnapshot().devices.find((d) => d.device.id === id)
}

/** A video stream for one device capability, open while the component is mounted. */
export function useCameraStream(deviceId: string, cap: string) {
  const hub = useHub()
  const [conn] = useState(() => new CameraStream(hub, deviceId, cap))
  useEffect(() => {
    conn.start()
    return () => conn.stop()
  }, [conn])
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  return { ...snapshot, conn }
}

interface Pending {
  token: object
  value: CommandValue | undefined
  boot: string | null
  /** Device state seq from the ack; the command shows in any state at or after it (§5.5). */
  ackSeq?: number
}

/**
 * Acked command to one capability, with the optimistic-UI rule from docs/PROTOCOL.md §5.5:
 * the sent value is shown until device state catches up with the ack's seq.
 */
export function useCapabilityCommand(deviceId: string, capId: string) {
  const hub = useHub()
  const view = useDevice(deviceId)
  const [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = view?.seq ?? 0
  const boot = view?.boot ?? null

  const caughtUp = pending?.ackSeq !== undefined && (boot !== pending.boot || seq >= pending.ackSeq)
  const active = pending && !caughtUp ? pending : null

  const send = useCallback(
    async (value?: CommandValue): Promise<AckMessage> => {
      const token = {}
      setError(null)
      setPending({ token, value, boot })
      const ack = await hub.command({ device_id: deviceId, cap: capId, value })
      setPending((p) => (p?.token !== token ? p : ack.ok ? { ...p, ackSeq: ack.seq ?? 0 } : null))
      if (!ack.ok) setError(ack.error?.message ?? ack.error?.code ?? 'Command failed')
      return ack
    },
    [hub, deviceId, capId, boot],
  )

  return {
    send,
    /** The value being applied, while the device hasn't reported it yet. */
    pendingValue: active ? active.value : undefined,
    /** Waiting for the device's ack. */
    busy: active !== null && active.ackSeq === undefined,
    error,
  }
}
