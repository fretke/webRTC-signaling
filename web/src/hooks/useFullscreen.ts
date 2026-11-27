import { useCallback, useEffect, useState, type RefObject } from 'react'

type WebkitVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

/**
 * Fullscreen for the app container. iPhone Safari has no element fullscreen,
 * so there it falls back to the video's native player.
 */
export function useFullscreen(container: RefObject<HTMLElement | null>, video: RefObject<HTMLVideoElement | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement != null)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const toggle = useCallback(async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {})
      return
    }
    const el = container.current
    if (el?.requestFullscreen) {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' })
        // Driving is a landscape job; Android allows the lock only in fullscreen.
        const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }
        await orientation.lock?.('landscape').catch(() => {})
      } catch {
        /* ignore */
      }
    } else {
      ;(video.current as WebkitVideo | null)?.webkitEnterFullscreen?.()
    }
  }, [container, video])

  return { isFullscreen, toggle }
}
