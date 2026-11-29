import { useEffect, useState } from 'react'
import { HubClient } from './lib/hub'
import { HubContext } from './hooks/useHub'
import { useHashRoute } from './hooks/useHashRoute'
import { Dashboard } from './views/Dashboard'
import { DeviceScreen } from './views/DeviceScreen'

/** One hub connection for the app; "#/" shows all controllers, "#/device/<id>" one of them full screen. */
export default function App() {
  const [hub] = useState(() => new HubClient())
  useEffect(() => {
    hub.start()
    return () => hub.stop()
  }, [hub])
  const { deviceId } = useHashRoute()

  return (
    <HubContext.Provider value={hub}>
      {deviceId ? <DeviceScreen key={deviceId} deviceId={deviceId} /> : <Dashboard />}
    </HubContext.Provider>
  )
}
