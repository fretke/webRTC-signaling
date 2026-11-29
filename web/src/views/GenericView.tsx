import { useRef, useState } from 'react'
import type { Capability, DeviceView } from '../../../shared/protocol'
import { useFullscreen } from '../hooks/useFullscreen'
import { DASHBOARD_HREF } from '../hooks/useHashRoute'
import { deviceKind, isWritable, platformOf } from '../lib/devices'
import { CapabilityWidget } from '../components/Widgets'
import { DeviceDetails } from '../components/DeviceDetails'
import { KindIcon } from '../components/KindIcon'
import { BackIcon, ExitFullscreenIcon, FullscreenIcon } from '../components/icons'

type Tab = 'controls' | 'details'

function groupOf(c: Capability): string {
  if (c.group) return c.group
  if (c.type === 'video') return 'Video'
  return isWritable(c) ? 'Controls' : 'Readings'
}

/** Groups capabilities, keeping the descriptor's order of first appearance. */
function grouped(caps: Capability[]): [string, Capability[]][] {
  const groups = new Map<string, Capability[]>()
  for (const c of caps) {
    const g = groupOf(c)
    groups.set(g, [...(groups.get(g) ?? []), c])
  }
  return [...groups]
}

/** Full-screen view for any device, built from its descriptor. */
export function GenericView({ view }: { view: DeviceView }) {
  const { device, online, state } = view
  const [tab, setTab] = useState<Tab>('controls')
  const pageRef = useRef<HTMLDivElement>(null)
  const noVideo = useRef<HTMLVideoElement>(null)
  const { isFullscreen, toggle } = useFullscreen(pageRef, noVideo)
  const kind = deviceKind(device)

  return (
    <div ref={pageRef} className="page page--device">
      <header className="page__head">
        <a className="icon-btn" href={DASHBOARD_HREF} aria-label="All controllers" title="All controllers">
          <BackIcon />
        </a>
        <div className="device-title">
          <span className={`card__icon card__icon--${kind.icon}`}>
            <KindIcon kind={kind.icon} />
          </span>
          <div>
            <h1>{device.name}</h1>
            <p>
              {kind.label} · {platformOf(device.hardware)}
            </p>
          </div>
        </div>
        <div className={`pill pill--${online ? 'live' : 'bad'}`} role="status">
          <span className="pill__dot" />
          {online ? 'Online' : 'Offline'}
        </div>
        <div className="page__actions">
          <div className="tabs" role="tablist">
            {(['controls', 'details'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                {t === 'controls' ? 'Controls' : 'Details'}
              </button>
            ))}
          </div>
          <button className="icon-btn" onClick={toggle} aria-label="Fullscreen" title="Fullscreen">
            {isFullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          </button>
        </div>
      </header>

      <main className="page__body">
        {tab === 'details' ? (
          <DeviceDetails view={view} />
        ) : (
          grouped(device.capabilities).map(([group, caps]) => (
            <section key={group} className="group">
              <h2 className="group__title">{group}</h2>
              <div className="widgets">
                {caps.map((c) => (
                  <CapabilityWidget key={c.id} deviceId={device.id} cap={c} value={state[c.id]} online={online} />
                ))}
              </div>
            </section>
          ))
        )}
      </main>
    </div>
  )
}
