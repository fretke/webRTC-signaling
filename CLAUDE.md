# CLAUDE.md — device hub (webRTC-signaling)

Context for Claude sessions working in this repo **or building a device that talks to it**
(e.g. ESP32 firmware on another machine). Read this first, then `docs/PROTOCOL.md`.

## The system

A home "swarm" of controllers (Raspberry Pi, ESP32, Arduino, …) that register with one central
hub and declare what they can do. A web dashboard lists every controller and controls it.

| Repo | What | Where it runs |
|---|---|---|
| **fretke/webRTC-signaling** (this) | The hub (Node + TypeScript) and the web UI (React) | Pi 5 `fretkedev`, port 3000 |
| **fretke/robot** (private) | Camera on a pan servo for now (`camera_pan`), a rover later: C++17, WebRTC video; drive is coded but not advertised until motors exist | Same Pi 5 |
| **hub-device** (local `../hub-device`) | Shared ESP8266/ESP32 library implementing the device side of this protocol | Linked into each board's firmware |
| ESP8266/ESP32 device projects, e.g. `../wemos d1mini`, `../led-strip`, `../gate` | Boards built on hub-device (the D1 mini: fake temperature, 0–360° servo; led-strip: 29 WS2812B LEDs with color and effects; gate: one relay pulsing the Nice gate's SbS input) | Boards on the same LAN |

Devices **describe** themselves (a JSON descriptor of typed capabilities); they never ship UI.
The dashboard renders generic controls per capability type, or a custom view per device `model`.
Video goes peer-to-peer over WebRTC; the hub only relays signaling.

Status (2026-11-29): protocol v1 implemented end to end and merged into `main`. The robot's
motor output is still a stub (it logs).

## Protocol: the source of truth

- **`docs/PROTOCOL.md`**: the full spec. Read it before changing any message or writing a device.
- **`shared/protocol.ts`**: every message and capability as TypeScript types (types only, no
  runtime code), shared by the hub and the UI.
- Runtime validation of what devices send: `src/hub/validate.ts`.

When you change the protocol, update **all** of these together: the spec, `shared/protocol.ts`,
`src/hub/validate.ts` / `Hub.ts`, the tests, the UI (`web/src/lib/devices.ts`, `Widgets.tsx`),
and every device implementation (the robot's `src/HubClient.cpp`, ESP32 firmware).

### Writing a new device (ESP32 etc.): the must-knows

Endpoint `ws://<hub>:3000/ws/device` (hub host is `fretkedev.local` on the LAN). One JSON object
per **text** frame, at most **16 KiB** per frame.

1. On connect, send `hello` within 5 s:
   `{"type":"hello","proto":1,"token":"…","boot":"<random per power-on>","device":{descriptor}}`
   - Descriptor: `id`, `name`, `model` (e.g. `fretke.curtain`; it picks the UI's custom view),
     `hardware` (e.g. `"ESP32-S3 DevKitC"`; shown on the dashboard card), `fw`, `capabilities[]`.
   - Ids (device and capability) match `[a-z0-9][a-z0-9_-]{0,31}`.
   - Capability types: `action`, `toggle`, `range` (min/max/step/unit), `enum` (options),
     `color` (value `"#rrggbb"`),
     `vector2` (deadman_ms, rate_ms), `sensor` (value_type number|bool|string, unit, precision),
     `video`. Optional `label`, `group`, `writable`, `timeout_ms`.
2. Wait for `welcome`, then send the **full** state: `{"type":"state","seq":1,"full":true,"values":{…}}`.
3. After that, send state **on change** with `seq` +1 each time (a partial `values` merges).
   `seq` restarts at 1 only when `boot` changes, i.e. after a reboot.
4. Commands arrive as `{"type":"command","id"?, "from", "cap", "value"?, "seq"?}`. If there is an
   `id`, reply `{"type":"ack","id":…,"ok":true|false,"seq":<your current state seq>,"error"?}`.
   An ack means *accepted*; completion shows up as state. `vector2` commands have no id: apply the
   newest `seq` per `from`.
5. Optional events: `{"type":"event","level":"info|warn|error","message":…}`.
6. **Safety rules (§9), mandatory:** stop moving when the hub connection is lost (the hub pings
   every 10 s; treat 20 s of silence as lost), honour `vector2` dead-man timeouts, validate every
   command locally, always accept `stop`, and boot idle.
7. Reconnect with backoff 1 s → 30 s plus jitter. Do **not** reconnect after close codes 4001
   (bad token), 4002 (protocol version), 4003 (bad descriptor) or 4009 (replaced by a newer
   connection).

Tokens are **on** (since 2026-11-30): the Pi's hub reads `/etc/device-hub/devices.json`
(`{"device-id": "token"}`, root:fretke 640) via `HUB_DEVICE_TOKENS_FILE`. A new device needs an
entry there (`openssl rand -hex 24`) and a hub restart; a missing or wrong token closes with 4001,
and the device must not reconnect until reflashed. The robot's token is `HUB_TOKEN` in
`/etc/default/robot`; `npm run fake-devices` needs `HUB_DEVICE_TOKENS_FILE` set to the same file.

For Arduino-framework boards (ESP8266/ESP32), use the **hub-device** library (`../hub-device`) instead of reimplementing the rules below; update it whenever the protocol changes.

Try a device without hardware: `tools/fake-devices.ts` is a complete, minimal device
implementation (a curtain, a weather station and an LED strip) in about 70 lines.

## Layout

```
docs/PROTOCOL.md        spec (v1, draft 0.2)
shared/protocol.ts      message types shared by hub and UI (types only)
src/index.ts            entry: env, listen, graceful shutdown
src/hub/Hub.ts          registry, state cache + seq rules, command routing + acks, streams, heartbeats
src/hub/validate.ts     descriptor and command validation
src/hub/server.ts       express (UI + GET /api/devices) and WebSocket routing (/ws/device, /ws/client; other paths get a 404)
src/hub/auth.ts         device tokens: HUB_DEVICE_TOKEN or HUB_DEVICE_TOKENS_FILE
src/mcp/                /mcp endpoint for AI tools: route.ts (HTTP + token), tools.ts, HubLink.ts (loopback /ws/client)
test/hub.test.ts        19 end-to-end tests over real sockets (node:test)
test/mcp.test.ts        8 end-to-end tests of /mcp with the MCP SDK's client
tools/fake-devices.ts   simulated devices for UI work
web/                    Vite + React 19 + TS UI, plain CSS (no UI library)
  src/lib/hub.ts          HubClient: the one shared connection and store (devices, state, events, commands, streams)
  src/lib/cameraStream.ts WebRTC stream for a `video` capability (+ "control" data channel)
  src/views/              Dashboard (cards), DeviceScreen (picks the view), RobotView (custom), GenericView
  src/components/         DeviceCard, Widgets (one per capability type), DeviceDetails, Joystick, …
```

RobotView (custom view for `fretke.rover`) shows only what the device declares: joystick, STOP and
speed (and WASD/Space/gamepad input) only with a `drive` vector2; a camera pan slider only with a
writable `camera_pan` range (`hooks/usePan.ts`): values go over the stream's control channel (hub fallback),
throttled to 80 ms while dragging; keys Q/E pan ±10°, R re-centers. With a writable
`video_quality` enum, a top-bar menu (`components/QualityMenu.tsx`, `hooks/useVideoQuality.ts`)
sends it through the hub (acked); the robot restarts its encoder, so the hook reports `switching`
for 3 s after the state changes and the stall overlay then says "Switching quality". The choice
applies to every viewer (one encoder).

Routes: `#/` is the dashboard; `#/device/<id>` is one device full screen. Custom views are
registered by `model` in `web/src/views/DeviceScreen.tsx`.

## Commands

```bash
npm test                 # builds the server (tsc -> dist/) and runs the tests
npm run typecheck        # server + tests + tools
npm run build            # server, then web UI (web/dist)
npm run build:server     # just the server
npm run fake-devices     # simulated devices against the running hub (HUB_URL to override)
npm run dev              # Vite on :5173, proxies /ws to :3000
cd web && npx tsc -b && npx eslint src   # UI typecheck + lint
```

Deploy on the Pi: `npm run build`, then `sudo systemctl restart robot-signaling`. The unit runs
`node dist/src/index.js`; its unit file lives in the robot repo (`systemd/`). Logs:
`journalctl -u robot-signaling`.

Remote access is **Tailscale only** (private, just the owner's devices): `tailscale serve` proxies
`https://<pi>.<tailnet>.ts.net` to `127.0.0.1:3000`. No router port forwards, no public exposure.
Devices stay on the LAN with plain `ws://` and tokens. `/ws/client` refuses browser upgrades whose
`Origin` is not the hub itself (Host or X-Forwarded-Host) or listed in `HUB_ALLOWED_ORIGINS`
(set in `/etc/default/device-hub`); a new dashboard origin needs an entry there.

## AI control (MCP)

`/mcp` on the hub's own port (3000) is an MCP server (Streamable HTTP, stateless) so AI apps can
read and control devices. It is **on only when `HUB_MCP_TOKEN` is set** (in
`/etc/default/device-hub`); otherwise `/mcp` is a 404. Clients send `Authorization: Bearer <token>`;
a missing or wrong one gets 401. Over Tailscale it is `https://<pi>.<tailnet>.ts.net/mcp`, since
`tailscale serve` already proxies the whole port.

- Tools (generic over capability types, `src/mcp/tools.ts`): `list_devices`, `get_device`
  (+ events seen since the hub started), `set_capability` (validates, waits for the ack, then up
  to 2 s for the state to show the value). `vector2` and `video` are not exposed. Inputs from small
  models are coerced where obvious ("50" → 50, "on" → true, "Warm" → warm, "ff0000" → #ff0000), and
  devices can be named by id or name.
- `HUB_MCP_EXCLUDE` (comma-separated device ids, in `/etc/default/device-hub`) hides devices from
  the tools entirely: not listed, and `get_device` / `set_capability` answer "No device". Used for
  `gate` (the gate opener: people only). The dashboard and `/api/devices` still show them.
- `HubLink` is an ordinary `/ws/client` client over loopback, opened lazily on the first request
  and reopened after a drop. Hub.ts knows nothing about MCP; AI commands carry their own `from`
  and are logged as `[mcp] device.cap = value → ok`.
- Where data goes: the hub sends nothing out. The AI app sends tool results (device names, state)
  to wherever its model runs: a local model (LM Studio, Ollama-based clients) keeps it on the
  LAN/tailnet; a cloud model (e.g. Claude) receives it.
- Client config, e.g. LM Studio `mcp.json`:
  `{"mcpServers":{"device-hub":{"url":"https://<pi>.<tailnet>.ts.net/mcp","headers":{"Authorization":"Bearer <token>"}}}}`
- Try it without hardware: run a hub with `PORT=3100 HUB_MCP_TOKEN=x node dist/src/index.js` and
  `HUB_URL=ws://127.0.0.1:3100/ws/device npm run fake-devices`, then point a client at
  `http://127.0.0.1:3100/mcp` (e.g. `npx @modelcontextprotocol/inspector`).

## Conventions and gotchas

- npm, not yarn (`yarn.lock` is stale; `package-lock.json` is authoritative).
- TypeScript strict everywhere. `erasableSyntaxOnly` is on: no enums, namespaces or constructor
  parameter properties. The server compiles to CommonJS in `dist/`, so always rebuild before
  restarting the service.
- `shared/protocol.ts` must stay types-only; the UI imports it with `import type` from
  `../../../shared/protocol`.
- Unknown capability types are valid (forward compatibility): the hub accepts them and the UI
  shows a placeholder. Keep a `default` branch when switching on `type`.
- The hub keeps devices in memory only: restarting it forgets offline devices.
- Changing the hub restarts every device's session. The robot reconnects by itself within a few
  seconds.
- UI changes are verified in headless Chromium (`/usr/bin/chromium` + puppeteer-core, installed
  in a scratch directory, not in this repo): load the page, check for console errors, take
  screenshots at desktop and phone widths.
