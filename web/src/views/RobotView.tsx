import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { DeviceView } from '../../../shared/protocol'
import { useCameraStream } from '../hooks/useHub'
import { DASHBOARD_HREF } from '../hooks/useHashRoute'
import { DeviceDetails } from '../components/DeviceDetails'
import { useStats } from '../hooks/useStats'
import { useWakeLock } from '../hooks/useWakeLock'
import { useFullscreen } from '../hooks/useFullscreen'
import { useIdle } from '../hooks/useIdle'
import { useDrive } from '../hooks/useDrive'
import { useToasts } from '../hooks/useToasts'
import { useLastFrame } from '../hooks/useLastFrame'
import { StatusPill } from '../components/StatusPill'
import { StatsPanel } from '../components/StatsPanel'
import { Hud } from '../components/Hud'
import { Joystick } from '../components/Joystick'
import { Toasts } from '../components/Toasts'
import { STATUS_TEXT, toneOf } from '../lib/status'
import {
  BackIcon,
  CloseIcon,
  ExitFullscreenIcon,
  FullscreenIcon,
  InfoIcon,
  RefreshIcon,
  RobotIcon,
  StatsIcon,
} from '../components/icons'

const STATS_KEY = 'robot.showStats'
const WEAK_TOAST_EVERY_MS = 30_000
const STALL_RECOVER_MS = 5000

function readShowStats() {
  try {
    return localStorage.getItem(STATS_KEY) === '1'
  } catch {
    return false
  }
}

/** Custom full-screen view for `fretke.rover` devices: camera, joystick, stop, speed. */
export function RobotView({ view }: { view: DeviceView }) {
  const cameraCap = view.device.capabilities.find((c) => c.type === 'video')?.id ?? 'camera'
  const { status, stream, pc, controlReady, conn } = useCameraStream(view.device.id, cameraCap)
  const [showDetails, setShowDetails] = useState(false)
  const appRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [showStats, setShowStats] = useState(readShowStats)
  const [aspect, setAspect] = useState(4 / 3)
  const live = status === 'live'

  const { toasts, push } = useToasts()
  const stats = useStats(pc, live)
  const stalled = live && stats.stalled
  const playing = live && !stalled
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(appRef, videoRef)
  const idle = useIdle(3500, playing)
  const hasFrame = useLastFrame(videoRef, canvasRef, playing)
  useWakeLock(live)

  const onStop = useCallback(() => push('Stopped', 'bad'), [push])
  const drive = useDrive(conn, controlReady, onStop)

  // --- video element wiring ---
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onResize = () => v.videoWidth && setAspect(v.videoWidth / v.videoHeight)
    v.addEventListener('resize', onResize)
    v.addEventListener('loadedmetadata', onResize)
    return () => {
      v.removeEventListener('resize', onResize)
      v.removeEventListener('loadedmetadata', onResize)
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(STATS_KEY, showStats ? '1' : '0')
    } catch {
      /* private mode */
    }
  }, [showStats])

  // --- notifications on transitions ---
  const prevStatus = useRef(status)
  const everLive = useRef(false)
  useEffect(() => {
    const prev = prevStatus.current
    prevStatus.current = status
    if (status === 'live' && prev !== 'live') {
      if (everLive.current) push('Robot reconnected', 'good')
      everLive.current = true
    } else if (prev === 'live' && status === 'offline') {
      push('Robot went offline', 'bad')
    }
  }, [status, push])

  const poorSince = useRef<number | null>(null)
  const lastWeakToast = useRef(0)
  useEffect(() => {
    if (stats.quality !== 'poor' || stats.stalled) {
      poorSince.current = null
      return
    }
    const now = performance.now()
    poorSince.current ??= now
    if (now - poorSince.current >= 1500 && now - lastWeakToast.current > WEAK_TOAST_EVERY_MS) {
      lastWeakToast.current = now
      push('Weak connection', 'warn')
    }
  }, [stats, push])

  // A stall that doesn't clear on its own (e.g. the camera pipeline restarted with
  // new RTP sequence numbers) is fixed by renegotiating the peer connection.
  useEffect(() => {
    if (!stalled) return
    const t = window.setTimeout(() => {
      push('Restarting video', 'warn')
      conn.reconnect()
    }, STALL_RECOVER_MS)
    return () => clearTimeout(t)
  }, [stalled, conn, push])

  useEffect(() => {
    if (drive.gamepad) push('Gamepad connected', 'info')
  }, [drive.gamepad, push])

  const tone = toneOf(status)
  const moving = drive.command.x !== 0 || drive.command.y !== 0

  return (
    <div ref={appRef} className={`app ${idle ? 'app--idle' : ''}`} style={{ '--video-ar': aspect } as CSSProperties}>
      <header className="topbar">
        <a className="icon-btn" href={DASHBOARD_HREF} aria-label="All controllers" title="All controllers">
          <BackIcon />
        </a>
        <div className="brand">
          <RobotIcon />
          <span>{view.device.name}</span>
        </div>
        <StatusPill status={status} quality={stats.quality} stalled={stalled} />
        <div className="topbar__actions">
          <button
            className={`icon-btn ${showDetails ? 'icon-btn--on' : ''}`}
            onClick={() => setShowDetails((s) => !s)}
            aria-pressed={showDetails}
            aria-label="Controller details"
            title="Controller details"
          >
            <InfoIcon />
          </button>
          <button
            className={`icon-btn ${showStats ? 'icon-btn--on' : ''}`}
            onClick={() => setShowStats((s) => !s)}
            aria-pressed={showStats}
            aria-label="Stream stats"
            title="Stream stats"
          >
            <StatsIcon />
          </button>
          <button className="icon-btn" onClick={toggleFullscreen} aria-label="Fullscreen" title="Fullscreen">
            {isFullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          </button>
        </div>
      </header>

      <main className="stage">
        <canvas ref={canvasRef} className={`lastframe ${hasFrame && !playing ? 'lastframe--shown' : ''}`} aria-hidden />
        <video ref={videoRef} className={`video ${playing ? 'video--live' : ''}`} autoPlay playsInline muted />

        {live && <Hud stats={stats} expanded={showStats} onClick={() => setShowStats((s) => !s)} />}
        {showStats && live && <StatsPanel stats={stats} />}

        {!playing && (
          <div className="overlay">
            <div className={`overlay__card glass ${stalled ? 'overlay__card--compact' : ''}`}>
              {stalled || tone === 'busy' ? (
                <div className="spinner" />
              ) : (
                <div className="overlay__icon">
                  <RobotIcon />
                </div>
              )}
              <p className="overlay__title">{stalled ? 'Video stalled' : STATUS_TEXT[status]}</p>
              <p className="overlay__hint">
                {stalled
                  ? 'No frames are arriving. Restarting the video automatically…'
                  : status === 'offline'
                    ? 'Waiting for the robot to come online. This page will connect automatically.'
                    : status === 'error'
                      ? 'Something went wrong while connecting.'
                      : 'Hang tight, this usually takes a second.'}
              </p>
              <button className="btn" onClick={() => conn.reconnect()}>
                <RefreshIcon /> Reconnect
              </button>
            </div>
          </div>
        )}
      </main>

      <Toasts toasts={toasts} />

      {showDetails && (
        <aside className="drawer glass" aria-label="Controller details">
          <header className="drawer__head">
            <h2>Details</h2>
            <button className="icon-btn" onClick={() => setShowDetails(false)} aria-label="Close details">
              <CloseIcon />
            </button>
          </header>
          <DeviceDetails view={view} />
        </aside>
      )}

      <section className={`controls ${controlReady ? '' : 'controls--disabled'}`} aria-label="Drive controls">
        <div className="controls__side controls__side--left">
          <Joystick onChange={drive.setJoystick} disabled={!controlReady} />
          <p className="controls__hint">{moving ? `${Math.round(drive.command.y * 100)}% · turn ${Math.round(drive.command.x * 100)}%` : 'Drag to drive'}</p>
        </div>
        <div className="controls__side controls__side--right">
          <button className="stop-btn" onClick={drive.stop} disabled={!controlReady} aria-label="Emergency stop">
            STOP
          </button>
          <label className="speed">
            <span className="speed__label">
              Max speed <b>{Math.round(drive.speed * 100)}%</b>
            </span>
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.1}
              value={drive.speed}
              onChange={(e) => drive.setSpeed(Number(e.target.value))}
            />
          </label>
          <p className="controls__hint controls__hint--keys">WASD · Space = stop</p>
        </div>
      </section>
    </div>
  )
}
