import { useEffect, useRef, useState } from 'react'
import { useRobot } from './hooks/useRobot'
import { useStats } from './hooks/useStats'
import { useWakeLock } from './hooks/useWakeLock'
import { useFullscreen } from './hooks/useFullscreen'
import { useIdle } from './hooks/useIdle'
import { StatusPill } from './components/StatusPill'
import { STATUS_TEXT, toneOf } from './lib/status'
import { StatsPanel } from './components/StatsPanel'
import { ExitFullscreenIcon, FullscreenIcon, RefreshIcon, RobotIcon, StatsIcon } from './components/icons'

const STATS_KEY = 'robot.showStats'

function readShowStats() {
  try {
    return localStorage.getItem(STATS_KEY) === '1'
  } catch {
    return false
  }
}

export default function App() {
  const { status, stream, pc, reconnect } = useRobot()
  const appRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [showStats, setShowStats] = useState(readShowStats)
  const live = status === 'live'

  const stats = useStats(pc, showStats && live)
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(appRef, videoRef)
  const idle = useIdle(3500, live)
  useWakeLock(live)

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])

  useEffect(() => {
    try {
      localStorage.setItem(STATS_KEY, showStats ? '1' : '0')
    } catch {
      /* private mode */
    }
  }, [showStats])

  const tone = toneOf(status)

  return (
    <div ref={appRef} className={`app ${idle ? 'app--idle' : ''}`}>
      <video ref={videoRef} className={`video ${live ? 'video--live' : ''}`} autoPlay playsInline muted />

      <header className="topbar">
        <div className="brand">
          <RobotIcon />
          <span>Robot</span>
        </div>
        <StatusPill status={status} />
        <div className="topbar__actions">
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

      {showStats && live && <StatsPanel stats={stats} />}

      {!live && (
        <div className="overlay">
          <div className="overlay__card glass">
            {tone === 'busy' ? <div className="spinner" /> : <div className="overlay__icon"><RobotIcon /></div>}
            <p className="overlay__title">{STATUS_TEXT[status]}</p>
            <p className="overlay__hint">
              {status === 'offline'
                ? 'Waiting for the robot to come online. This page will connect automatically.'
                : status === 'error'
                  ? 'Something went wrong while connecting.'
                  : 'Hang tight, this usually takes a second.'}
            </p>
            <button className="btn" onClick={reconnect}>
              <RefreshIcon /> Reconnect
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
