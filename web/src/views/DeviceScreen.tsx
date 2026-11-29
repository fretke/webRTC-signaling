import type { ComponentType } from 'react'
import type { DeviceView } from '../../../shared/protocol'
import { useDevice, useHubSnapshot } from '../hooks/useHub'
import { DASHBOARD_HREF } from '../hooks/useHashRoute'
import { GenericView } from './GenericView'
import { RobotView } from './RobotView'
import { BackIcon } from '../components/icons'

/** Custom full-screen views by descriptor `model`; everything else gets the generic view. */
const CUSTOM_VIEWS: Record<string, ComponentType<{ view: DeviceView }>> = {
  'fretke.rover': RobotView,
}

export function DeviceScreen({ deviceId }: { deviceId: string }) {
  const view = useDevice(deviceId)
  const { connection } = useHubSnapshot()

  if (!view) {
    return (
      <div className="page">
        <header className="page__head">
          <a className="icon-btn" href={DASHBOARD_HREF} aria-label="All controllers">
            <BackIcon />
          </a>
        </header>
        <main className="page__body">
          <div className="empty glass">
            <h2>{connection === 'open' ? 'Unknown controller' : 'Connecting to hub…'}</h2>
            <p>
              {connection === 'open' ? (
                <>
                  The hub doesn't know a controller called <code>{deviceId}</code>.
                </>
              ) : (
                'The controller will show up once the hub answers.'
              )}
            </p>
            <a className="btn" href={DASHBOARD_HREF}>
              All controllers
            </a>
          </div>
        </main>
      </div>
    )
  }

  const View = (view.device.model && CUSTOM_VIEWS[view.device.model]) || GenericView
  return <View view={view} />
}
