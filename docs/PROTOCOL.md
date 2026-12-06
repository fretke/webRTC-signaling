# Device Hub Protocol, v1 (draft)

Status: **draft 0.2**, 2026-11-29 (0.2: ordering rules §5.5, media-server-ready
streams §7.4). Implemented by the hub (`src/hub/`), the robot (`HubClient`) and the
viewer UI; message types live in `shared/protocol.ts`.

## 1. Overview

Three kinds of participants:

| Role | Examples | Talks to |
|---|---|---|
| **Device** | Pi robot, ESP32 curtain servo, (later) a gateway for non-WiFi Arduinos | Hub |
| **Hub** | This repo (`webrtc-signaling`, to be renamed) | Devices and clients |
| **Client** | The React dashboard, scripts | Hub |

A device connects to the hub, introduces itself with a **descriptor** (what it
is and which **capabilities** it has), then reports **state** and executes
**commands**. Clients see every known device, render controls from the
descriptor, and send commands through the hub. Video does not pass through the
hub: the hub only relays WebRTC signaling and media flows peer-to-peer.

Principles:

1. **The device is the source of truth.** The hub caches state but never
   invents it. On reconnect the device resends everything.
2. **Safety lives on the device.** The hub and the network can vanish at any
   moment. Devices must reach a safe state without any message telling them to
   (see [§9](#9-device-safety-requirements)).
3. **Devices describe, clients draw.** Devices never ship HTML. Clients render
   generic widgets per capability type, and may register a richer custom view
   for a device `model`.
4. **Prefer absolute commands.** "Set position to 40" is safe to repeat;
   "move down a bit" is not.
5. **Be lenient in what you accept.** Unknown fields are ignored. Unknown
   message types are ignored, except that a request carrying an `id` gets an
   `error` reply.

## 2. Transport

- WebSocket, one JSON object per **text** frame, UTF-8.
- Endpoints on the hub (default port 3000):
  - `/ws/device`: devices
  - `/ws/client`: clients
  - Upgrades on any other path are refused with HTTP 404.
- `GET /api/devices` returns the same list as the `devices` message, for
  debugging.
- Max frame size **16 KiB**. A descriptor must fit in one frame. This limit is
  for ESP32 RAM, not the hub.
- Every message has a `type` string. Field names are `lower_snake_case`.
- Timestamps (`ts`) are milliseconds since the Unix epoch and are **added by the
  hub**, because devices may have no clock.
- Numbers are plain JSON numbers (no NaN or Infinity). Booleans are JSON booleans.

### Identifiers

| Thing | Format | Notes |
|---|---|---|
| Device id | `[a-z0-9][a-z0-9_-]{0,31}` | Stable across reboots, e.g. `robot`, `curtain-livingroom`, or MAC-derived `esp32-a1b2c3` |
| Capability id | same format | Unique within a device |
| Message `id` | any string ≤ 64 chars | Chosen by the sender of a request, echoed in the reply |
| Stream `sid` | any string ≤ 64 chars | Chosen by the hub |

### Heartbeats

The hub sends WebSocket **ping control frames** every `heartbeat_s` seconds
(default 10). Both IXWebSocket and arduinoWebSockets answer pings automatically.

- Hub side: a device or client that sends nothing (pong included) for
  `2 × heartbeat_s` is considered dead, and its socket is closed.
- Device side: if nothing arrives from the hub (pings included) for
  `2 × heartbeat_s`, the device treats the hub as lost. It enters its safe state
  and reconnects.

### Reconnect

Use exponential backoff starting at 1 s, capped at 30 s, with ±20% jitter. Reset
the backoff after a `welcome`.

### Close codes

| Code | Meaning | Who reconnects? |
|---|---|---|
| 1000 / 1001 | Normal close / hub going down | yes |
| 4000 | Protocol error (bad JSON, missing `hello`) | yes, after backoff |
| 4001 | Unauthorized (bad token) | **no** (flash a new token) |
| 4002 | Unsupported `proto` version | **no** |
| 4003 | Invalid descriptor | **no** (firmware bug) |
| 4009 | Replaced: another connection registered the same device id | **no** (the newer connection wins) |
| 4010 | `hello` not received within 5 s | yes |

## 3. Descriptor

Sent by the device in `hello`. It describes the device and its capabilities.

```json
{
  "id": "curtain-livingroom",
  "name": "Living room curtain",
  "model": "fretke.curtain",
  "fw": "0.1.0",
  "capabilities": [ ... ]
}
```

| Field | Req | Description |
|---|---|---|
| `id` | ✔ | Device id (see §2). |
| `name` | ✔ | Human-readable default name. The hub may later override it with a user-chosen name. |
| `model` |  | Reverse-DNS-ish type string. Clients use it to pick a custom view; the generic view is the fallback. |
| `hardware` |  | What the controller physically is, e.g. `Raspberry Pi 5 Model B Rev 1.0` or `ESP32-S3`. Shown in the UI. |
| `fw` |  | Firmware version string, shown in the UI. |
| `capabilities` | ✔ | 1–32 capability objects. Order is the default display order. |

The descriptor may change only on a new `hello`. Changing capabilities at
runtime is not supported in v1.

## 4. Capabilities

Every capability has these fields:

| Field | Req | Description |
|---|---|---|
| `id` | ✔ | Capability id. |
| `type` | ✔ | One of the types below. Clients render unknown types as an "unsupported" placeholder. |
| `label` |  | Display label; defaults to `id`. |
| `group` |  | Free-text group name; clients may visually group capabilities that share it. |
| `writable` |  | Whether clients may send commands. Default depends on type (see table). |
| `timeout_ms` |  | How long the hub waits for an `ack` before failing a command. Default 5000. |

| Type | Value | Default `writable` | Extra fields | Generic widget |
|---|---|---|---|---|
| `action` | none | true (always) | `confirm`: bool, asks the user before sending | Button |
| `toggle` | `bool` | true | none | Switch |
| `range` | `number` | true | `min`✔, `max`✔, `step`, `unit` | Slider + number |
| `enum` | `string` | true | `options`✔: `[{ "value", "label"? }]` | Segmented control / select |
| `color` | `string` `"#rrggbb"` | true | none | Color picker |
| `vector2` | `{ "x", "y" }`, each in −1…1 | true (always) | `rate_ms` (default 100), `deadman_ms`✔ | Joystick |
| `sensor` | `number` / `bool` / `string` | false (always) | `value_type`✔, `unit`, `precision` | Read-only value |
| `video` | none | n/a | `transport`: `"webrtc"` (v1; `"rtp"` / `"rtsp"` reserved, §7.4), `control_channel`: bool | Video player |

Notes per type:

- **action**: a command with no `value` (or `null`). Used for one-shot things:
  `stop`, `home`, `snapshot`.
- **range / toggle / enum** with `writable: false` are read-only displays that
  still get a fitting widget, e.g. battery as a range bar.
- **color**: an sRGB color as `"#rrggbb"` hex. The hub accepts either case; devices report it
  lowercase. Brightness is not part of the color: use a separate `range` for it.
- **vector2**: continuous control. Clients resend the current value every
  `rate_ms` while the input is held, and send exactly one `{x:0, y:0}` on
  release. These commands carry **no `id`** (fire-and-forget, never acked; see
  §6) but do carry a `seq` (§5.5). The device **must** stop if no `vector2` command arrives within
  `deadman_ms`.
- **sensor**: devices push new values via `state`. Clients never command them.
- **video**: see [§7 Streams](#7-streams-webrtc). `control_channel: true` means
  the device also accepts commands on the stream's data channel (§7.3).

## 5. Device ↔ Hub messages

### 5.1 Handshake

```
device → hub   hello
hub → device   welcome            (or close with a 4xxx code)
device → hub   state  (full: true)
```

```json
{ "type": "hello", "proto": 1, "token": "…", "boot": "k3f9a1", "device": { …descriptor… } }
```

`boot` is a random string generated once per power-on (8+ chars, e.g. from
`esp_random()`). It scopes `seq` numbers (see [§5.5](#55-ordering-and-races)).
A reconnect without a reboot keeps the same `boot`.

```json
{ "type": "welcome", "proto": 1, "heartbeat_s": 10, "ts": 1764412800000 }
```

The device must send `hello` within 5 s of connecting, and must not send
anything else before `welcome`. It must send a full `state` right after
`welcome`.

If a device id is already connected, the hub closes the **old** socket with
4009 and keeps the new one. This handles half-open TCP sockets after a WiFi
drop, which are common on ESP32.

### 5.2 State

```json
{ "type": "state", "seq": 1, "full": true, "values": { "position": 40, "moving": false } }
{ "type": "state", "seq": 2, "values": { "moving": true } }
```

- `seq` is required. It is a per-device counter that starts at 1 for each
  `boot` and increases by 1 with every state change the device makes (see §5.5).
- `values` maps capability id → current value. `action` and `video`
  capabilities have no value.
- `full: true` replaces the hub's cached state; otherwise values are merged.
- Send on change, not periodically. For noisy sensors, throttle to at most
  10 messages per second per capability. The hub may coalesce updates before
  forwarding.
- For `vector2`, reporting the value currently being applied is optional.

### 5.3 Commands and acks

```json
hub → device   { "type": "command", "id": "h42", "from": "c7f3", "cap": "position", "value": 40 }
device → hub   { "type": "ack", "id": "h42", "ok": true, "seq": 7 }
device → hub   { "type": "ack", "id": "h42", "ok": false, "seq": 6,
                 "error": { "code": "busy", "message": "Calibrating" } }
```

- `from` is the id of the client that sent the command, added by the hub. It is
  `"hub"` for commands the hub originates itself.
- `seq` in an ack is the device's state `seq` **right after** it handled the
  command. Any `state` with this `seq` or higher already reflects the command
  (see §5.5).
- An `ack` means the device **accepted** the command, not that the action
  finished. Completion shows up as `state` (e.g. `moving: false`,
  `position: 40`).
- The device validates every command itself (range, enum membership, its own
  safety rules), even though the hub has already validated it.
- Commands without an `id` (vector2) are never acked.
- Device-side error codes: `invalid_value`, `busy`, `unsupported`, `fault`,
  or any device-specific `lower_snake_case` code.

### 5.4 Events

These are one-off notifications, not state. The hub forwards them to clients
and keeps the last 50 per device in memory.

```json
{ "type": "event", "level": "warn", "message": "End stop reached", "cap": "position", "code": "limit" }
```

`level`: `info` | `warn` | `error`. `cap` and `code` are optional.

### 5.5 Ordering and races

One WebSocket connection is already ordered (TCP), so messages don't carry a
global sequence number. Order breaks down in four places, and each has its own
rule:

| Race | Rule |
|---|---|
| **Reconnect overlap**: a stale socket still delivers frames after the new one has registered | Once the hub has replaced a socket (4009), it ignores any further frames from the old one. |
| **Old state overtaking new**: after hub coalescing, or across a reconnect | State carries `(boot, seq)`. Within the same `boot`, the hub and clients drop any `state` whose `seq` is ≤ the last one they applied. A new `boot` resets: its first `state` must be `full`. |
| **Optimistic UI**: the user drags a slider to 60, and a state with 40 that the device sent before handling the command arrives afterwards | The client shows its pending value until it receives an `ack` with `seq = N`, then shows device state only from `seq ≥ N` onwards. On `ok: false` it reverts right away. |
| **Two paths for continuous commands**: `vector2` commands over the hub and over the control channel (§7.3) can interleave | `vector2` commands carry `seq`, a counter per client and capability. The device keeps the last `seq` per `(from, cap)` and drops anything not newer. A `vector2` command without `seq` is always applied. |

When **two clients** command the same capability, the device handles commands
in arrival order and the last one wins. Every client sees the outcome through
`state`. Leases (§12) are the future fix if that's not good enough.

The hub forwards the device's `boot` and `seq` to clients unchanged, so
clients can use the same rules.

## 6. Client ↔ Hub messages

### 6.1 Handshake and device list

On connect, the hub sends:

```json
{ "type": "welcome", "proto": 1, "client": "c7f3", "heartbeat_s": 10, "ts": … }
{ "type": "devices", "devices": [
    { "device": { …descriptor… }, "online": true,  "boot": "k3f9a1", "seq": 7, "state": { … }, "last_seen": … },
    { "device": { …descriptor… }, "online": false, "boot": "x81bq0", "seq": 3, "state": { … }, "last_seen": … }
] }
```

The hub remembers devices that disconnected, so clients can show them greyed
out with their last known state. In v1 this is in memory only, so a hub restart
forgets offline devices.

Live updates:

```json
{ "type": "device-online",  "device": { …descriptor… }, "boot": "k3f9a1", "seq": 1, "state": { … }, "ts": … }
{ "type": "device-offline", "device_id": "curtain-livingroom", "ts": … }
{ "type": "state", "device_id": "curtain-livingroom", "boot": "k3f9a1", "seq": 8, "values": { … }, "full": false, "ts": … }
{ "type": "event", "device_id": "curtain-livingroom", "level": "warn", "message": "…", "ts": … }
```

`device-online` is also sent when an already-known device reconnects with a
changed descriptor. Clients replace their copy.

### 6.2 Commands

```json
client → hub   { "type": "command", "id": "u1", "device_id": "curtain-livingroom", "cap": "position", "value": 40 }
hub → client   { "type": "ack", "id": "u1", "ok": true, "seq": 7 }
client → hub   { "type": "command", "device_id": "robot", "cap": "drive", "value": { "x": 0.2, "y": 0.8 }, "seq": 513 }
```

The hub:

1. Validates the command. It fails it immediately if:
   - the device is unknown or offline, or
   - the capability is unknown or not writable, or
   - the value doesn't match the schema (wrong type, out of range, not in
     `options`).
2. Rewrites `id` to a hub-unique id, forwards the command to the device, and
   maps the device's `ack` back to the client's `id`.
3. If no ack arrives within `timeout_ms`, replies with `ok: false` and code
   `timeout`. A late ack is dropped.

Commands without `id` are forwarded as-is and get no reply, unless validation
fails, in which case the hub sends an `error`.

Hub-side error codes: `unknown_device`, `offline`, `unknown_cap`,
`not_writable`, `not_a_stream`, `unknown_stream`, `invalid_value`,
`invalid_message`, `unknown_type`, `timeout`, `unauthorized`.

### 6.3 Errors

For a request that cannot be answered with an `ack`, or for a malformed message:

```json
{ "type": "error", "ref": "u1", "code": "invalid_value", "message": "position must be 0..100" }
```

## 7. Streams (WebRTC)

The hub relays signaling between a client and a **media endpoint** for one
`video` capability. The endpoint makes the offer, as the robot does today.

In v1 the media endpoint is always the device itself (peer-to-peer). The client
never learns what the endpoint is: it only sees a `sid` and `signal` messages.
That lets the hub later route the same `sid` to a media server instead, with no
change to the client protocol (see [§7.4](#74-media-server-future)).

### 7.1 Opening

```
client → hub      { "type": "stream-open", "id": "u2", "device_id": "robot", "cap": "camera" }
hub → client      { "type": "ack", "id": "u2", "ok": true, "sid": "s9" }
hub → device      { "type": "stream-open", "sid": "s9", "cap": "camera", "client": "c7f3" }
device → hub      { "type": "signal", "sid": "s9", "data": { "type": "offer", "sdp": "…" } }
hub → client      { "type": "signal", "sid": "s9", "data": { "type": "offer", "sdp": "…" } }
client → hub      { "type": "signal", "sid": "s9", "data": { "type": "answer", "sdp": "…" } }
either → other    { "type": "signal", "sid": "s9", "data": { "type": "candidate",
                    "candidate": "candidate:…", "sdp_mid": "0" } }
```

The hub routes `signal` by `sid` and never inspects `data`. A client may hold
several streams. A second `stream-open` from the same client for the same
device and capability makes the hub close the old stream first. This replaces
today's "repeated connect replaces the old connection" behaviour.

### 7.2 Closing

```json
{ "type": "stream-close", "sid": "s9", "reason": "client-left" }
```

Either side may send it, and the hub forwards it to the other side. The hub
generates it itself when:

- a client disconnects: sent to the device for each of that client's streams;
- a device disconnects: sent to the client.

### 7.3 Control channel (optional, low latency)

If the `video` capability has `control_channel: true`, the device creates a
data channel labelled `control` on the peer connection. Over it, the client may
send the same `command` messages as in §6.2, minus `device_id`. The device
handles them exactly like hub commands and sends acks back on the same channel.

This exists for latency-sensitive input (driving): it skips the hub hop.
Commands sent this way bypass hub validation and any future leases, so the
device's own validation is mandatory. The device treats them as if `from` were
the `client` given in `stream-open`, which keeps the `vector2` `seq` rule in
§5.5 working across both paths. State and events still go through the hub.

The control channel is an optimization, never a requirement: clients must fall
back to hub commands when it isn't open. With a media server (§7.4) it isn't
available at all.

### 7.4 Media server (future)

With pure peer-to-peer, each viewer costs the **device** one more peer
connection and one more copy of its upload bandwidth (about 1 Mbps per viewer
for the robot). A browser watching 10 cameras holds 10 peer connections. That
works on a LAN but doesn't scale.

A selective forwarding unit (SFU) fixes this. Each camera sends **once** to the
SFU, and each viewer gets **one** connection carrying every camera it watches.
An SFU forwards packets without transcoding, so it is cheap enough to run on
the Pi 5 hub.

How it slots in without breaking v1:

- A device may declare `"transport": "rtp"` (or `"rtsp"`) on its `video`
  capability, and give `"publish": { … }` details. For an RTP source, the hub
  answers `welcome` with where to send the stream (host and port), and the device
  sends RTP there continuously, independent of viewers. This fits the robot
  well: GStreamer already produces RTP and would just send it to the media
  server instead of `127.0.0.1:6000`.
- When a client sends `stream-open` for such a capability, the hub routes the
  `sid` to the media server rather than the device. The media server makes the
  offer, and the client code doesn't change.
- `"transport": "webrtc"` devices keep working peer-to-peer.

Candidates, to be evaluated when needed:

| Server | Fit |
|---|---|
| **Janus** (streaming plugin) | Ingests plain RTP: closest to today's pipeline. Mature, written in C, has a JSON/WebSocket API the hub would drive. |
| **MediaMTX** | Single binary. Ingests RTSP/RTMP/SRT/WebRTC (WHIP), serves WebRTC (WHEP). The easiest option for many off-the-shelf IP cameras. |
| **mediasoup** | A Node library, so it would live inside the hub. The most control, and the most code to write. |

The thresholds for when it becomes worth it: more than ~3 simultaneous viewers
of one camera, viewers over the internet (the SFU's public address replaces
per-device NAT traversal), recording, or cameras that can't speak WebRTC
themselves.

## 8. Authentication (v1)

- **Devices**: `hello.token` is checked against the hub config:
  `HUB_DEVICE_TOKENS_FILE` (a JSON file mapping device id → token), or
  `HUB_DEVICE_TOKEN` (one shared token while prototyping). With neither set,
  the hub accepts every device and logs a warning. A mismatch closes the socket with 4001. Over plain `ws://` the
  token is visible on the LAN, which is acceptable for v1, which is LAN-only.
- **Clients**: no login in v1; reach the hub only over the LAN or a private
  network (e.g. Tailscale). Browser upgrades to `/ws/client` must carry an
  `Origin` that is the hub's own (its Host, or X-Forwarded-Host behind a
  proxy) or explicitly allowed (`HUB_ALLOWED_ORIGINS`); otherwise the hub
  answers 403. This blocks cross-site WebSocket hijacking.
- **Before exposing the hub to the internet** (v2): TLS (`wss://`) for
  everyone, user login with a session cookie checked at the WebSocket upgrade,
  and per-device tokens only.

## 9. Device safety requirements

These rules are normative. A device implementation is not conforming without
them.

1. **Safe state on hub loss.** On socket close, or on heartbeat silence for
   `2 × heartbeat_s`, stop all motion and enter the device's safe state. For a
   motor, that means stopping it. For a curtain, finish or abort the current
   move, never start a new one.
2. **Dead-man for `vector2`.** If no command arrives within `deadman_ms`, apply
   zero, whatever path the commands came from.
3. **Validate locally.** Clamp or reject out-of-range values even though the
   hub validated them.
4. **Stop always wins.** An `action` named `stop` (by convention) must be
   accepted in every state, including `busy`.
5. **Boot safe.** After power-on, actuators stay idle until the first command.

## 10. Examples

### 10.1 Robot (Pi 5)

```json
{
  "id": "robot",
  "name": "Robot",
  "model": "fretke.rover",
  "fw": "0.2.0",
  "capabilities": [
    { "id": "camera",   "type": "video", "transport": "webrtc", "control_channel": true },
    { "id": "drive",    "type": "vector2", "label": "Drive", "rate_ms": 100, "deadman_ms": 500 },
    { "id": "stop",     "type": "action", "label": "Stop" },
    { "id": "cpu_temp", "type": "sensor", "value_type": "number", "unit": "°C", "precision": 1, "group": "System" },
    { "id": "wifi_rssi","type": "sensor", "value_type": "number", "unit": "dBm", "group": "System" }
  ]
}
```

The client has a custom view registered for `fretke.rover`: the existing
video + joystick UI. Any other client gets a video player, a joystick, a button
and two readouts.

### 10.2 Curtain (ESP32 + servo)

```json
{
  "id": "curtain-livingroom",
  "name": "Living room curtain",
  "model": "fretke.curtain",
  "fw": "0.1.0",
  "capabilities": [
    { "id": "position", "type": "range", "label": "Position", "min": 0, "max": 100, "step": 1, "unit": "%", "timeout_ms": 2000 },
    { "id": "preset",   "type": "enum", "label": "Preset",
      "options": [ { "value": "open", "label": "Open" }, { "value": "half" }, { "value": "closed", "label": "Closed" } ] },
    { "id": "stop",     "type": "action", "label": "Stop" },
    { "id": "moving",   "type": "sensor", "value_type": "bool" }
  ]
}
```

### 10.3 Session transcript

```
D→H  {"type":"hello","proto":1,"token":"t0k","boot":"k3f9a1","device":{…curtain…}}
H→D  {"type":"welcome","proto":1,"heartbeat_s":10,"ts":1764412800000}
D→H  {"type":"state","seq":1,"full":true,"values":{"position":0,"preset":"closed","moving":false}}
H→C  {"type":"device-online","device":{…},"boot":"k3f9a1","seq":1,"state":{…},"ts":…}

C→H  {"type":"command","id":"u1","device_id":"curtain-livingroom","cap":"position","value":60}
H→D  {"type":"command","id":"h17","from":"c7f3","cap":"position","value":60}
D→H  {"type":"ack","id":"h17","ok":true,"seq":2}
H→C  {"type":"ack","id":"u1","ok":true,"seq":2}
D→H  {"type":"state","seq":2,"values":{"moving":true}}
H→C  {"type":"state","device_id":"curtain-livingroom","boot":"k3f9a1","seq":2,"values":{"moving":true},"ts":…}
D→H  {"type":"state","seq":3,"values":{"position":60,"preset":"half","moving":false}}
H→C  {"type":"state","device_id":"curtain-livingroom","boot":"k3f9a1","seq":3,"values":{…},"ts":…}

      … WiFi drops; the hub misses two heartbeats …
H→C  {"type":"device-offline","device_id":"curtain-livingroom","ts":…}
```

## 11. Migration from the pre-hub protocol (done)

| Before (single robot) | v1 |
|---|---|
| Single WebSocket path, roles mixed | `/ws/device` and `/ws/client` |
| `{"type":"id"}` on connect | `welcome` |
| Robot: `{"type":"register","role":"robot"}` | `hello` with descriptor + token |
| Viewer: `find-robot` / hub: `{"type":"robot","id"}` | `devices` snapshot + `device-online` |
| Viewer → robot: `connect` | `stream-open` |
| `offer` / `answer` / `ice` with `to` / `from` peer ids | `signal` with `sid`; candidate fields `candidate`, `sdp_mid` |
| `peer-left` | `stream-close` |
| `list`, broadcast-without-`to` | removed |
| Data channel `data`, `{"type":"drive","x","y"}`, `{"type":"stop"}` | Data channel `control`: `{"type":"command","cap":"drive","value":{"x","y"}}` and `{"type":"command","id":…,"cap":"stop"}` |

Done on 2026-11-29: the robot and the viewer UI both speak v1, and the hub no
longer serves the old protocol.

## 12. Out of scope for v1 (but the design leaves room)

- **Gateways**: one connection hosting several devices (serial, BLE or ESP-NOW
  bridges for non-WiFi Arduinos). Planned: `hello` carries `devices: [ … ]` and
  every device→hub message gains `device_id`. v1 device messages omit it, which
  means "the device of this connection".
- **Leases**: exclusive control of a capability (`lease-acquire` /
  `lease-release`, shown in the UI as "Alice is driving").
- **Persistence**: user-chosen names, rooms, and remembering offline devices
  across hub restarts.
- **Automations and scenes**: hub-originated commands. These already fit, since
  the hub can send `command` itself.
- **OTA firmware updates.**
- **Media server**: see §7.4.
- **MQTT bridge.** The message shapes map directly onto topics:

  | Message | Topic | Retained |
  |---|---|---|
  | descriptor | `hub/<device_id>/descriptor` | yes |
  | state | `hub/<device_id>/state/<cap>` | yes |
  | online | `hub/<device_id>/online` (LWT `false`) | yes |
  | command | `hub/<device_id>/cmd/<cap>` | no |
  | ack | `hub/<device_id>/ack` | no |
  | event | `hub/<device_id>/event` | no |
