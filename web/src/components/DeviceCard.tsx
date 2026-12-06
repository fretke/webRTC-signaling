import type { DeviceView } from '../../../shared/protocol'
import { capLabel, deviceKind, platformOf, readings, relativeTime } from '../lib/devices'
import { deviceHref } from '../hooks/useHashRoute'
import { KindIcon } from './KindIcon'
import { ExpandIcon } from './icons'

const MAX_CHIPS = 5

/** One controller on the dashboard. The whole card opens the full-screen device view. */
export function DeviceCard({ view, now }: { view: DeviceView; now: number }) {
  const { device, online, state, last_seen } = view
  const kind = deviceKind(device)
  const values = readings(device, state)
  const chips = device.capabilities.slice(0, MAX_CHIPS)
  const more = device.capabilities.length - chips.length

  return (
    <a className={`card ${online ? '' : 'card--offline'}`} href={deviceHref(device.id)} aria-label={`Open ${device.name}`}>
      <div className="card__head">
        <span className={`card__icon card__icon--${kind.icon}`}>
          <KindIcon kind={kind.icon} />
        </span>
        <div className="card__title">
          <h2>{device.name}</h2>
          <p>
            {kind.label} · {platformOf(device.hardware)}
          </p>
        </div>
        <span className="card__expand" aria-hidden>
          <ExpandIcon />
        </span>
      </div>

      <div className="card__status">
        <span className={`dot ${online ? 'dot--live' : 'dot--bad'}`} />
        {online ? 'Online' : `Offline · seen ${relativeTime(last_seen, now)}`}
      </div>

      {values.length > 0 && (
        <dl className="card__readings">
          {values.map(({ cap, text }) => (
            <div key={cap.id} className="reading">
              <dt>{capLabel(cap)}</dt>
              <dd>
                {cap.type === 'color' && <span className="swatch" style={{ background: text }} />}
                {text}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <ul className="chips" aria-label="Capabilities">
        {chips.map((c) => (
          <li key={c.id} className="chip" title={`${c.type}: ${c.id}`}>
            {capLabel(c)}
          </li>
        ))}
        {more > 0 && <li className="chip chip--more">+{more}</li>}
      </ul>

      <p className="card__meta">
        {device.hardware ?? 'Hardware not reported'}
        {device.fw && <> · fw {device.fw}</>}
      </p>
    </a>
  )
}
