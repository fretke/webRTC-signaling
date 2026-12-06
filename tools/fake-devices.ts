// Simulated controllers for developing the UI without hardware: a curtain (actuator), a
// weather station (sensors) and an LED strip (color). They speak the real device protocol to a running hub.
//
//   npm run build:server && npm run fake-devices          (hub on ws://127.0.0.1:3000)
//   HUB_URL=ws://fretkedev.local:3000/ws/device npm run fake-devices
//   HUB_DEVICE_TOKENS_FILE=/etc/device-hub/devices.json npm run fake-devices   (hub with tokens;
//   or HUB_TOKEN=... for a shared token). The ids are curtain-livingroom, weather-balcony
// and leds-desk.
//
// They disappear from the dashboard (shown as offline) when this process stops, and are
// forgotten when the hub restarts.

import fs from "fs";
import WebSocket from "ws";
import type { DeviceDescriptor, StateValues } from "../shared/protocol";

const HUB_URL = process.env.HUB_URL ?? "ws://127.0.0.1:3000/ws/device";
const TOKENS: Record<string, string> = process.env.HUB_DEVICE_TOKENS_FILE
  ? JSON.parse(fs.readFileSync(process.env.HUB_DEVICE_TOKENS_FILE, "utf8"))
  : {};
const tokenFor = (id: string) => TOKENS[id] ?? process.env.HUB_TOKEN;

interface Command { id?: string; cap: string; value?: unknown }
interface Ctx {
    sendState(values: StateValues, full?: boolean): void;
    ack(ok: boolean, error?: { code: string; message?: string }): void;
    event(e: { level: string; message: string; cap?: string }): void;
}

function device(descriptor: DeviceDescriptor, initial: StateValues, onCommand: (m: Command, d: Ctx) => void) {
  const ws = new WebSocket(HUB_URL);
  let seq = 0; const state: StateValues = { ...initial };
  const sendState = (values: StateValues, full = false) => { Object.assign(state, values); ws.send(JSON.stringify({ type: 'state', seq: ++seq, full, values: full ? state : values })); };
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', proto: 1, token: tokenFor(descriptor.id), boot: 'sim-' + descriptor.id, device: descriptor })));
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'welcome') sendState({}, true);
    if (m.type === 'command') onCommand(m, { sendState, ack: (ok: boolean, error?: { code: string; message?: string }) => m.id && ws.send(JSON.stringify({ type: 'ack', id: m.id, ok, seq, ...(error ? { error } : {}) })), event: (e: { level: string; message: string; cap?: string }) => ws.send(JSON.stringify({ type: 'event', ...e })) });
  });
  return { ws, sendState, state };
}
let moveTimer: NodeJS.Timeout | undefined;
device({ id: 'curtain-livingroom', name: 'Living room curtain', model: 'fretke.curtain', hardware: 'ESP32-S3 DevKitC (simulated)', fw: '0.1.0',
  capabilities: [
    { id: 'position', type: 'range', label: 'Position', min: 0, max: 100, step: 1, unit: '%' },
    { id: 'preset', type: 'enum', label: 'Preset', options: [{ value: 'open', label: 'Open' }, { value: 'half', label: 'Half' }, { value: 'closed', label: 'Closed' }] },
    { id: 'light', type: 'toggle', label: 'Status LED' },
    { id: 'stop', type: 'action', label: 'Stop' },
    { id: 'moving', type: 'sensor', label: 'Moving', value_type: 'bool' },
    { id: 'rssi', type: 'sensor', label: 'Wi-Fi signal', value_type: 'number', unit: 'dBm', precision: 0, group: 'System' },
  ] }, { position: 20, preset: 'closed', light: false, moving: false, rssi: -61 },
  (m, d) => {
    const moveTo = (p: number) => { d.ack(true); d.sendState({ moving: true }); clearTimeout(moveTimer); moveTimer = setTimeout(() => { d.sendState({ position: p, moving: false, preset: p === 100 ? 'open' : p === 0 ? 'closed' : 'half' }); d.event({ level: 'info', message: `Reached ${p}%`, cap: 'position' }); }, 1200); };
    if (m.cap === 'position') moveTo(m.value as number);
    else if (m.cap === 'preset') moveTo(({ open: 100, half: 50, closed: 0 } as Record<string, number>)[m.value as string] ?? 0);
    else if (m.cap === 'light') { d.sendState({ light: m.value as boolean }); d.ack(true); }
    else if (m.cap === 'stop') { clearTimeout(moveTimer); d.sendState({ moving: false }); d.ack(true); d.event({ level: 'warn', message: 'Stopped by user', cap: 'stop' }); }
  });
const w = device({ id: 'weather-balcony', name: 'Balcony weather', model: 'fretke.weather', hardware: 'Arduino Uno R4 WiFi (simulated)', fw: '1.3.2',
  capabilities: [
    { id: 'temperature', type: 'sensor', label: 'Temperature', value_type: 'number', unit: '°C', precision: 1 },
    { id: 'humidity', type: 'sensor', label: 'Humidity', value_type: 'number', unit: '%', precision: 0 },
    { id: 'battery', type: 'range', label: 'Battery', min: 0, max: 100, unit: '%', writable: false },
    { id: 'rain', type: 'sensor', label: 'Raining', value_type: 'bool' },
  ] }, { temperature: 4.2, humidity: 81, battery: 76, rain: false }, () => {});
device({ id: 'leds-desk', name: 'Desk LEDs', model: 'fretke.leds', hardware: 'Wemos D1 mini (simulated)', fw: '0.1.0',
  capabilities: [
    { id: 'power', type: 'toggle', label: 'Power' },
    { id: 'color', type: 'color', label: 'Color' },
    { id: 'brightness', type: 'range', label: 'Brightness', min: 0, max: 100, step: 1, unit: '%' },
    { id: 'effect', type: 'enum', label: 'Effect', options: [{ value: 'solid', label: 'Solid' }, { value: 'breathe', label: 'Breathe' }, { value: 'rainbow', label: 'Rainbow' }] },
  ] }, { power: true, color: '#ff7f00', brightness: 60, effect: 'solid' },
  (m, d) => {
    const ok = m.cap === 'color' ? /^#[0-9a-f]{6}$/i.test(String(m.value)) : true;
    if (ok) d.sendState({ [m.cap]: m.cap === 'color' ? String(m.value).toLowerCase() : m.value as boolean | number | string });
    d.ack(ok, ok ? undefined : { code: 'invalid_value' });
  });
setInterval(() => w.sendState({ temperature: Math.round((4 + Math.random()) * 10) / 10 }), 3000);
console.log(`Simulated curtain-livingroom, weather-balcony and leds-desk connected to ${HUB_URL}`);
