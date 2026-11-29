import type { KindIcon as Kind } from '../lib/devices'
import { ActuatorIcon, CameraIcon, ChipIcon, GaugeIcon, RobotIcon } from './icons'

export function KindIcon({ kind }: { kind: Kind }) {
  switch (kind) {
    case 'rover':
      return <RobotIcon />
    case 'camera':
      return <CameraIcon />
    case 'actuator':
      return <ActuatorIcon />
    case 'sensor':
      return <GaugeIcon />
    default:
      return <ChipIcon />
  }
}
