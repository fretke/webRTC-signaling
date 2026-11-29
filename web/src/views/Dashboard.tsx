import { useEffect, useState } from 'react'
import { useHubSnapshot } from '../hooks/useHub'
import { DeviceCard } from '../components/DeviceCard'
import { HubIcon } from '../components/icons'

/** All controllers the hub knows about, online first. */
export function Dashboard() {
  const { connection, devices } = useHubSnapshot()
  const online = devices.filter((d) => d.online).length

  // Re-render every 10 s so "seen 3 min ago" stays current.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(t)
  }, [])

  const hubTone = connection === 'open' ? 'live' : connection === 'connecting' ? 'busy' : 'bad'
  const hubText = connection === 'open' ? 'Hub connected' : connection === 'connecting' ? 'Connecting to hub' : 'Hub unreachable'

  return (
    <div className="page">
      <header className="page__head">
        <div className="brand">
          <HubIcon />
          <span>Controllers</span>
        </div>
        <div className={`pill pill--${hubTone}`} role="status">
          <span className="pill__dot" />
          {hubText}
        </div>
      </header>

      <main className="page__body">
        <p className="page__summary">
          {devices.length === 0
            ? 'No controllers yet'
            : `${online} of ${devices.length} controller${devices.length === 1 ? '' : 's'} online`}
        </p>

        {devices.length === 0 ? (
          <div className="empty glass">
            <HubIcon />
            <h2>Nothing connected</h2>
            <p>
              Controllers appear here as soon as they connect to <code>{`ws://${location.host}/ws/device`}</code> and say
              hello.
            </p>
          </div>
        ) : (
          <div className="grid">
            {devices.map((view) => (
              <DeviceCard key={view.device.id} view={view} now={now} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
