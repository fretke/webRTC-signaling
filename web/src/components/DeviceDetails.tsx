import { useEffect, useState, type ReactNode } from 'react'
import type { DeviceView } from '../../../shared/protocol'
import { useHubSnapshot } from '../hooks/useHub'
import { capLabel, capSummary, deviceKind, formatValue, hasState, isKnownCapability, isWritable, relativeTime } from '../lib/devices'

/** Everything the hub knows about one device: identity, session, capabilities, state, events, raw descriptor. */
export function DeviceDetails({ view }: { view: DeviceView }) {
  const { device, online, boot, seq, state, last_seen } = view
  const events = useHubSnapshot().events[device.id] ?? []
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [])

  return (
    <div className="details">
      <section>
        <h3>Identity</h3>
        <dl className="kv">
          <Row k="Name" v={device.name} />
          <Row k="ID" v={<code>{device.id}</code>} />
          <Row k="Kind" v={deviceKind(device).label} />
          <Row k="Hardware" v={device.hardware ?? '—'} />
          <Row k="Model" v={device.model ? <code>{device.model}</code> : '—'} />
          <Row k="Firmware" v={device.fw ?? '—'} />
        </dl>
      </section>

      <section>
        <h3>Session</h3>
        <dl className="kv">
          <Row k="Status" v={<span className={online ? 'tone-live' : 'tone-bad'}>{online ? 'Online' : 'Offline'}</span>} />
          <Row k={online ? 'Last message' : 'Last seen'} v={relativeTime(last_seen, now)} />
          <Row k="Boot" v={boot ? <code>{boot}</code> : '—'} />
          <Row k="State seq" v={seq} />
        </dl>
      </section>

      <section>
        <h3>Capabilities · {device.capabilities.length}</h3>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Capability</th>
                <th>Type</th>
                <th>Access</th>
                <th>Value</th>
                <th>Spec</th>
              </tr>
            </thead>
            <tbody>
              {device.capabilities.map((c) => {
                const known = isKnownCapability(c)
                return (
                  <tr key={c.id}>
                    <td>
                      {capLabel(c)}
                      {c.label && <small> {c.id}</small>}
                    </td>
                    <td>
                      <code>{c.type}</code>
                    </td>
                    <td>{!known ? '?' : isWritable(c) ? 'write' : hasState(c) ? 'read' : c.type === 'video' ? 'stream' : '—'}</td>
                    <td className="num">{known && hasState(c) ? formatValue(c, state[c.id]) : ''}</td>
                    <td className="dim">{known ? capSummary(c) : 'unsupported by this UI'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h3>Events · {events.length}</h3>
        {events.length === 0 ? (
          <p className="dim">No events since this page opened.</p>
        ) : (
          <ol className="events">
            {[...events].reverse().map((e, i) => (
              <li key={`${e.ts}-${i}`} className={`event event--${e.level}`}>
                <time>{new Date(e.ts).toLocaleTimeString()}</time>
                <span className="event__msg">
                  {e.message || <i>no message</i>}
                  {(e.cap || e.code) && (
                    <small>
                      {' '}
                      {[e.cap, e.code].filter(Boolean).join(' · ')}
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section>
        <details className="raw">
          <summary>Raw state</summary>
          <pre>{JSON.stringify(state, null, 2)}</pre>
        </details>
        <details className="raw">
          <summary>Raw descriptor</summary>
          <pre>{JSON.stringify(device, null, 2)}</pre>
        </details>
      </section>
    </div>
  )
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="kv__row">
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  )
}
