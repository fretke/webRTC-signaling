import type { ConnectionStatus } from './robotConnection'

export const STATUS_TEXT: Record<ConnectionStatus, string> = {
  signaling: 'Connecting to server',
  searching: 'Looking for robot',
  offline: 'Robot offline',
  connecting: 'Connecting to robot',
  live: 'Live',
  reconnecting: 'Reconnecting',
  error: 'Connection error',
}

type Tone = 'live' | 'busy' | 'bad'

export function toneOf(status: ConnectionStatus): Tone {
  if (status === 'live') return 'live'
  if (status === 'offline' || status === 'error') return 'bad'
  return 'busy'
}
