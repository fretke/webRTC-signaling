import { useEffect, useState } from 'react'

/** Routes: "#/" (dashboard) and "#/device/<id>" (one device, full screen). */
export function useHashRoute(): { deviceId: string | null } {
  const [hash, setHash] = useState(() => location.hash)
  useEffect(() => {
    const onChange = () => setHash(location.hash)
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  const match = /^#\/device\/([^/]+)$/.exec(hash)
  return { deviceId: match?.[1] ? decodeURIComponent(match[1]) : null }
}

export const deviceHref = (id: string) => `#/device/${encodeURIComponent(id)}`
export const DASHBOARD_HREF = '#/'
