// Presentation helpers for devices and capabilities: what kind of controller it is,
// how to format values, which capabilities to surface on a card.

import type { Capability, DeviceDescriptor, StateValue, StateValues } from '../../../shared/protocol'

export type KindIcon = 'rover' | 'camera' | 'actuator' | 'sensor' | 'chip'

export interface DeviceKind {
  label: string
  icon: KindIcon
}

const KNOWN_TYPES = new Set(['action', 'toggle', 'range', 'enum', 'color', 'vector2', 'sensor', 'video'])

/** Unknown capability types are allowed by the protocol; the UI shows a placeholder for them. */
export const isKnownCapability = (c: { type: string }) => KNOWN_TYPES.has(c.type)

export function isWritable(c: Capability): boolean {
  switch (c.type) {
    case 'action':
    case 'vector2':
      return true
    case 'toggle':
    case 'range':
    case 'enum':
    case 'color':
      return c.writable !== false
    default:
      return false
  }
}

export function hasState(c: Capability): boolean {
  return c.type !== 'action' && c.type !== 'video'
}

/** What the device does, judged from its capabilities. */
export function deviceKind(d: DeviceDescriptor): DeviceKind {
  const types = new Set(d.capabilities.map((c) => c.type))
  if (types.has('video') && types.has('vector2')) return { label: 'Rover', icon: 'rover' }
  if (types.has('video')) return { label: 'Camera', icon: 'camera' }
  if (d.capabilities.some((c) => isWritable(c))) return { label: 'Actuator', icon: 'actuator' }
  if (types.has('sensor') || types.has('range')) return { label: 'Sensor', icon: 'sensor' }
  return { label: 'Controller', icon: 'chip' }
}

/** Board family from the free-text `hardware` field, e.g. "Raspberry Pi 5 Model B" -> "Raspberry Pi". */
export function platformOf(hardware: string | undefined): string {
  if (!hardware) return 'Unknown board'
  if (/raspberry\s*pi/i.test(hardware)) return 'Raspberry Pi'
  if (/esp32/i.test(hardware)) return 'ESP32'
  if (/esp8266/i.test(hardware)) return 'ESP8266'
  if (/arduino/i.test(hardware)) return 'Arduino'
  return hardware
}

export function capLabel(c: { id: string; label?: string }): string {
  return c.label ?? c.id
}

export function formatValue(c: Capability, value: StateValue | undefined): string {
  if (value === undefined) return '—'
  switch (c.type) {
    case 'sensor':
      if (typeof value === 'number') return `${value.toFixed(c.precision ?? 1)}${c.unit ? ` ${c.unit}` : ''}`
      if (typeof value === 'boolean') return value ? 'Yes' : 'No'
      return String(value)
    case 'range':
      return typeof value === 'number' ? `${value}${c.unit ? ` ${c.unit}` : ''}` : String(value)
    case 'toggle':
      return value === true ? 'On' : value === false ? 'Off' : String(value)
    case 'enum':
      return c.options.find((o) => o.value === value)?.label ?? String(value)
    case 'color':
      return String(value).toLowerCase()
    case 'vector2':
      return typeof value === 'object' ? `x ${value.x.toFixed(2)}, y ${value.y.toFixed(2)}` : String(value)
    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
}

/** Short spec of a capability for tables, e.g. "0–100 %" or "dead-man 500 ms". */
export function capSummary(c: Capability): string {
  switch (c.type) {
    case 'range':
      return `${c.min}–${c.max}${c.unit ? ` ${c.unit}` : ''}${c.step ? `, step ${c.step}` : ''}`
    case 'enum':
      return c.options.map((o) => o.label ?? o.value).join(' · ')
    case 'vector2':
      return `every ${c.rate_ms ?? 100} ms, dead-man ${c.deadman_ms} ms`
    case 'sensor':
      return `${c.value_type}${c.unit ? ` (${c.unit})` : ''}`
    case 'video':
      return [c.transport ?? 'webrtc', c.control_channel ? 'control channel' : null].filter(Boolean).join(' · ')
    case 'action':
      return c.confirm ? 'asks to confirm' : ''
    default:
      return ''
  }
}

/** Up to `max` capabilities with values worth showing on a card, with their current values. */
export function readings(d: DeviceDescriptor, state: StateValues, max = 4) {
  return d.capabilities
    .filter((c) => isKnownCapability(c) && hasState(c) && c.type !== 'vector2' && state[c.id] !== undefined)
    .slice(0, max)
    .map((c) => ({ cap: c, text: formatValue(c, state[c.id]) }))
}

export function relativeTime(ts: number | null, now = Date.now()): string {
  if (ts === null) return 'never'
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s} s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(ts).toLocaleString()
}
