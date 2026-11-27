import { useCallback, useEffect, useRef, useState } from 'react'

/** True after `ms` without pointer/keyboard activity. `poke()` resets it. */
export function useIdle(ms: number, enabled: boolean) {
  const [idle, setIdle] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const poke = useCallback(() => {
    setIdle(false)
    clearTimeout(timer.current)
    if (enabled) timer.current = window.setTimeout(() => setIdle(true), ms)
  }, [ms, enabled])

  useEffect(() => {
    poke()
    const events = ['pointermove', 'pointerdown', 'keydown'] as const
    events.forEach((e) => window.addEventListener(e, poke))
    return () => {
      clearTimeout(timer.current)
      events.forEach((e) => window.removeEventListener(e, poke))
    }
  }, [poke])

  return idle
}
