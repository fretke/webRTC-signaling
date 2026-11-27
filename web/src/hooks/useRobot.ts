import { useEffect, useState, useSyncExternalStore } from 'react'
import { RobotConnection } from '../lib/robotConnection'

/** One connection for the page's lifetime; started on mount, stopped on unmount. */
export function useRobot() {
  const [conn] = useState(() => new RobotConnection())
  useEffect(() => {
    conn.start()
    return () => conn.stop()
  }, [conn])
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  return { ...snapshot, reconnect: () => conn.reconnect(), sendToRobot: (d: string) => conn.sendToRobot(d) }
}
