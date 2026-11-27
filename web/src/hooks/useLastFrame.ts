import { useEffect, useState, type RefObject } from 'react'

/**
 * Copies the playing video into a canvas once a second, so the last good frame
 * can be shown (blurred) while the stream is reconnecting instead of a blank screen.
 * Returns whether the canvas holds a frame.
 */
export function useLastFrame(video: RefObject<HTMLVideoElement | null>, canvas: RefObject<HTMLCanvasElement | null>, capturing: boolean) {
  const [hasFrame, setHasFrame] = useState(false)

  useEffect(() => {
    if (!capturing) return
    const grab = () => {
      const v = video.current
      const c = canvas.current
      if (!v || !c || v.readyState < 2 || !v.videoWidth) return
      if (c.width !== v.videoWidth) c.width = v.videoWidth
      if (c.height !== v.videoHeight) c.height = v.videoHeight
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height)
      setHasFrame(true)
    }
    grab()
    const t = window.setInterval(grab, 1000)
    return () => clearInterval(t)
  }, [video, canvas, capturing])

  return hasFrame
}
