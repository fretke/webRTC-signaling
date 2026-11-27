import { useCallback, useEffect, useRef, useState } from 'react'

export type ToastTone = 'info' | 'good' | 'warn' | 'bad'
export interface Toast {
  id: number
  text: string
  tone: ToastTone
}

const TTL_MS = 3000

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)
  const timers = useRef(new Set<number>())

  const push = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = nextId.current++
    // Max three on screen; a repeat of the newest message just replaces it.
    setToasts((t) => [...t.filter((x) => x.text !== text).slice(-2), { id, text, tone }])
    const timer = window.setTimeout(() => {
      timers.current.delete(timer)
      setToasts((t) => t.filter((x) => x.id !== id))
    }, TTL_MS)
    timers.current.add(timer)
  }, [])

  useEffect(() => {
    const set = timers.current
    return () => set.forEach(clearTimeout)
  }, [])

  return { toasts, push }
}
