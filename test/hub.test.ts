// End-to-end tests of the hub protocol (docs/PROTOCOL.md) over real WebSockets.
// Run: npm test

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createHubServer, type HubServer, type HubServerOptions } from "../src/hub/server";
import type { ClientWelcomeMessage, DeviceDescriptor, DeviceView, DeviceWelcomeMessage, StateValues } from "../shared/protocol";

const quiet = { log() {}, warn() {} };

const CURTAIN: DeviceDescriptor = {
    id: "curtain",
    name: "Curtain",
    model: "test.curtain",
    capabilities: [
        { id: "position", type: "range", min: 0, max: 100, unit: "%", timeout_ms: 150 },
        { id: "preset", type: "enum", options: [{ value: "open" }, { value: "closed" }] },
        { id: "light", type: "toggle" },
        { id: "tint", type: "color" },
        { id: "stop", type: "action" },
        { id: "moving", type: "sensor", value_type: "bool" },
        { id: "battery_level", type: "range", min: 0, max: 100, writable: false },
    ],
};

const ROBOT = {
    id: "robot",
    name: "Robot",
    capabilities: [
        { id: "camera", type: "video", transport: "webrtc" },
        { id: "drive", type: "vector2", deadman_ms: 500 },
        { id: "future", type: "hologram" }, // unknown type: not a DeviceDescriptor on purpose
    ],
};

// Messages in tests are checked loosely: any JSON object.
type Msg = Record<string, any>;
type Pred = string | ((m: Msg) => boolean);

interface Peer {
    ws: WebSocket;
    closed: Promise<{ code: number; reason: string }>;
    send(obj: object): void;
    next(p?: Pred, ms?: number): Promise<Msg>;
    none(p: Pred, ms?: number): Promise<void>;
}

let ctx: HubServer & { base: string };

async function start(opts: HubServerOptions = {}) {
    const hub = createHubServer({ logger: quiet, helloTimeoutMs: 200, authorize: (_id, token) => token !== "bad", ...opts });
    await new Promise<void>((resolve) => hub.server.listen(0, "127.0.0.1", resolve));
    const { port } = hub.server.address() as { port: number };
    ctx = { ...hub, base: `ws://127.0.0.1:${port}` };
}

beforeEach(() => start());

afterEach(async () => {
    await ctx.close();
});

// Opens a socket with a message inbox. next(type | predicate) resolves with the first matching
// message (already received or future); none() asserts nothing matching arrives within a window.
function open(path: string, wsOpts?: WebSocket.ClientOptions): Promise<Peer> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(ctx.base + path, wsOpts);
        const inbox: Msg[] = [];
        const waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
        const closed = new Promise<{ code: number; reason: string }>((r) =>
            ws.on("close", (code, reason) => r({ code, reason: reason.toString() })));
        ws.on("message", (data) => {
            const msg = JSON.parse(data.toString()) as Msg;
            const i = waiters.findIndex((w) => w.pred(msg));
            if (i >= 0) waiters.splice(i, 1)[0]!.resolve(msg);
            else inbox.push(msg);
        });
        const toPred = (p: Pred) => (typeof p === "string" ? (m: Msg) => m.type === p : p);
        const peer: Peer = {
            ws,
            closed,
            send: (obj) => ws.send(JSON.stringify(obj)),
            next(p = () => true, ms = 1000) {
                const pred = toPred(p);
                const i = inbox.findIndex(pred);
                if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]!);
                return new Promise((res, rej) => {
                    const w = { pred, resolve: (m: Msg) => { clearTimeout(timer); res(m); } };
                    const timer = setTimeout(() => {
                        waiters.splice(waiters.indexOf(w), 1);
                        rej(new Error(`timed out waiting for ${typeof p === "string" ? p : "message"}`));
                    }, ms);
                    waiters.push(w);
                });
            },
            async none(p, ms = 150) {
                await new Promise((r) => setTimeout(r, ms));
                assert.equal(inbox.find(toPred(p)), undefined, "unexpected message");
            },
        };
        ws.on("open", () => resolve(peer));
        ws.on("error", reject);
    });
}

interface DeviceOpts {
    boot?: string;
    token?: string;
    state?: StateValues;
    wsOpts?: WebSocket.ClientOptions;
}

async function device(descriptor: object = CURTAIN, { boot = "boot1", token = "t", state, wsOpts }: DeviceOpts = {}) {
    const d = await open("/ws/device", wsOpts);
    d.send({ type: "hello", proto: 1, token, boot, device: descriptor });
    const welcome = (await d.next("welcome")) as DeviceWelcomeMessage;
    if (state) d.send({ type: "state", seq: 1, full: true, values: state });
    return Object.assign(d, { welcome });
}

async function client() {
    const c = await open("/ws/client");
    const welcome = (await c.next("welcome")) as ClientWelcomeMessage;
    const devices = ((await c.next("devices")).devices) as DeviceView[];
    return Object.assign(c, { welcome, devices });
}

// ------------------------------------------------------------------ handshake

test("device hello gets welcome; clients see it online with state", async () => {
    const c = await client();
    assert.deepEqual(c.devices, []);
    assert.equal(c.welcome.proto, 1);

    const d = await device(CURTAIN, { state: { position: 10, moving: false } });
    assert.equal(d.welcome.proto, 1);
    assert.equal(typeof d.welcome.heartbeat_s, "number");

    const online = await c.next("device-online");
    assert.equal(online.device.id, "curtain");
    assert.equal(online.boot, "boot1");

    const state = await c.next("state");
    assert.equal(state.device_id, "curtain");
    assert.equal(state.full, true);
    assert.equal(state.seq, 1);
    assert.deepEqual(state.values, { position: 10, moving: false });

    const late = await client();
    assert.equal(late.devices.length, 1);
    assert.equal(late.devices[0]!.online, true);
    assert.deepEqual(late.devices[0]!.state, { position: 10, moving: false });
});

test("hello is rejected with the right close codes", async () => {
    const cases: [object, number][] = [
        [{ type: "hello", proto: 2, boot: "b", device: CURTAIN }, 4002],
        [{ type: "hello", proto: 1, boot: "b", device: { ...CURTAIN, id: "Bad Id" } }, 4003],
        [{ type: "hello", proto: 1, boot: "b", device: { ...CURTAIN, capabilities: [] } }, 4003],
        [{ type: "hello", proto: 1, boot: "b", device: { ...CURTAIN, capabilities: [{ id: "x", type: "range", min: 5, max: 1 }] } }, 4003],
        [{ type: "hello", proto: 1, boot: "b", token: "bad", device: CURTAIN }, 4001],
        [{ type: "hello", proto: 1, device: CURTAIN }, 4000],
        [{ type: "state", seq: 1, values: {} }, 4000],
    ];
    for (const [hello, code] of cases) {
        const d = await open("/ws/device");
        d.send(hello);
        assert.equal((await d.closed).code, code, JSON.stringify(hello));
    }
});

test("device that never says hello is closed with 4010", async () => {
    const d = await open("/ws/device");
    assert.equal((await d.closed).code, 4010);
});

test("unknown capability types are accepted for forward compatibility", async () => {
    const c = await client();
    await device(ROBOT);
    const online = await c.next("device-online");
    assert.equal(online.device.capabilities[2].type, "hologram");
});

// ------------------------------------------------------------------ state and ordering

test("stale state is dropped and partial state merges", async () => {
    const c = await client();
    const d = await device(CURTAIN, { state: { position: 0, moving: false } });
    await c.next("state");

    d.send({ type: "state", seq: 3, values: { moving: true } });
    d.send({ type: "state", seq: 2, values: { position: 99 } }); // older than 3: dropped
    d.send({ type: "state", seq: 4, values: { position: 50, nonsense: 1, stop: 1 } });

    assert.equal((await c.next("state")).seq, 3);
    const s4 = await c.next("state");
    assert.equal(s4.seq, 4);
    assert.deepEqual(s4.values, { position: 50 }, "unknown and stateless capabilities are filtered");
    await c.none("state");

    const late = await client();
    assert.deepEqual(late.devices[0]!.state, { position: 50, moving: true });
    assert.equal(late.devices[0]!.seq, 4);
});

test("reconnect with the same boot keeps state; a new boot resets it", async () => {
    const d1 = await device(CURTAIN, { boot: "A", state: { position: 30 } });
    await new Promise((r) => setTimeout(r, 50));
    d1.ws.close();
    await d1.closed;

    const d2 = await device(CURTAIN, { boot: "A" });
    let c = await client();
    assert.equal(c.devices[0]!.seq, 1);
    assert.deepEqual(c.devices[0]!.state, { position: 30 });
    d2.send({ type: "state", seq: 1, values: { position: 1 } }); // not newer within boot A: dropped
    await c.none("state");
    d2.ws.close();
    await d2.closed;

    await device(CURTAIN, { boot: "B" });
    c = await client();
    assert.equal(c.devices[0]!.boot, "B");
    assert.equal(c.devices[0]!.seq, 0);
    assert.deepEqual(c.devices[0]!.state, {});
});

// ------------------------------------------------------------------ commands

test("command round trip maps ids and carries from and seq", async () => {
    const c = await client();
    const d = await device(CURTAIN, { state: { position: 0 } });

    c.send({ type: "command", id: "u1", device_id: "curtain", cap: "position", value: 40 });
    const cmd = await d.next("command");
    assert.notEqual(cmd.id, "u1");
    assert.equal(cmd.from, c.welcome.client);
    assert.equal(cmd.cap, "position");
    assert.equal(cmd.value, 40);

    d.send({ type: "ack", id: cmd.id, ok: true, seq: 2 });
    assert.deepEqual(await c.next("ack"), { type: "ack", id: "u1", ok: true, seq: 2 });

    c.send({ type: "command", id: "u2", device_id: "curtain", cap: "stop" });
    const stop = await d.next("command");
    assert.equal(stop.value, undefined);
    d.send({ type: "ack", id: stop.id, ok: false, error: { code: "busy", message: "calibrating" } });
    const nack = await c.next("ack");
    assert.equal(nack.ok, false);
    assert.equal(nack.error.code, "busy");
});

test("color commands take #rrggbb in either case", async () => {
    const c = await client();
    const d = await device(CURTAIN);
    for (const [i, value] of ["#ff8800", "#00AAff"].entries()) {
        c.send({ type: "command", id: `c${i}`, device_id: "curtain", cap: "tint", value });
        const cmd = await d.next("command");
        assert.equal(cmd.cap, "tint");
        assert.equal(cmd.value, value);
        d.send({ type: "ack", id: cmd.id, ok: true });
        assert.equal((await c.next((m) => m.type === "ack" && m.id === `c${i}`)).ok, true);
    }
});

test("invalid commands are rejected by the hub", async () => {
    const c = await client();
    const d = await device(CURTAIN);
    await device({ ...CURTAIN, id: "gone" }).then(async (g) => { g.ws.close(); await g.closed; });

    const cases: [Msg, string][] = [
        [{ device_id: "nope", cap: "position", value: 1 }, "unknown_device"],
        [{ device_id: "gone", cap: "position", value: 1 }, "offline"],
        [{ device_id: "curtain", cap: "nope", value: 1 }, "unknown_cap"],
        [{ device_id: "curtain", cap: "moving", value: true }, "not_writable"],
        [{ device_id: "curtain", cap: "battery_level", value: 5 }, "not_writable"],
        [{ device_id: "curtain", cap: "position", value: 101 }, "invalid_value"],
        [{ device_id: "curtain", cap: "position", value: "5" }, "invalid_value"],
        [{ device_id: "curtain", cap: "preset", value: "half" }, "invalid_value"],
        [{ device_id: "curtain", cap: "light", value: 1 }, "invalid_value"],
        [{ device_id: "curtain", cap: "stop", value: 1 }, "invalid_value"],
        [{ device_id: "curtain", cap: "tint", value: "red" }, "invalid_value"],
        [{ device_id: "curtain", cap: "tint", value: "#12345" }, "invalid_value"],
        [{ device_id: "curtain", cap: "tint", value: 0xff0000 }, "invalid_value"],
    ];
    for (const [i, [cmd, code]] of cases.entries()) {
        c.send({ type: "command", id: `x${i}`, ...cmd });
        const ack = await c.next((m) => m.type === "ack" && m.id === `x${i}`);
        assert.equal(ack.ok, false);
        assert.equal(ack.error.code, code, JSON.stringify(cmd));
    }
    await d.none("command");
});

test("commands time out when the device never acks", async () => {
    const c = await client();
    const d = await device(CURTAIN);
    c.send({ type: "command", id: "slow", device_id: "curtain", cap: "position", value: 1 });
    const cmd = await d.next("command");
    const ack = await c.next("ack", 1000);
    assert.equal(ack.id, "slow");
    assert.equal(ack.error.code, "timeout");

    d.send({ type: "ack", id: cmd.id, ok: true }); // late ack is dropped
    await c.none("ack");
});

test("vector2 commands without id are forwarded with seq and never acked", async () => {
    const c = await client();
    const d = await device(ROBOT);

    c.send({ type: "command", device_id: "robot", cap: "drive", value: { x: 0.5, y: -1 }, seq: 7 });
    const cmd = await d.next("command");
    assert.equal(cmd.id, undefined);
    assert.equal(cmd.seq, 7);
    assert.deepEqual(cmd.value, { x: 0.5, y: -1 });

    c.send({ type: "command", device_id: "robot", cap: "drive", value: { x: 2, y: 0 } });
    const err = await c.next("error");
    assert.equal(err.code, "invalid_value");
    await c.none("ack");
});

test("device disconnect fails in-flight commands and marks it offline", async () => {
    const c = await client();
    const d = await device(CURTAIN, { state: { position: 7 } });
    c.send({ type: "command", id: "u1", device_id: "curtain", cap: "position", value: 1 });
    await d.next("command");
    d.ws.close();

    const ack = await c.next("ack");
    assert.equal(ack.error.code, "offline");
    assert.equal((await c.next("device-offline")).device_id, "curtain");

    const late = await client();
    assert.equal(late.devices[0]!.online, false);
    assert.deepEqual(late.devices[0]!.state, { position: 7 });
});

test("a second connection with the same device id replaces the first", async () => {
    const c = await client();
    const d1 = await device(CURTAIN, { boot: "A", state: { position: 1 } });
    await c.next("state");
    const d2 = await device(CURTAIN, { boot: "A" });

    assert.equal((await d1.closed).code, 4009);
    await c.none("device-offline");

    c.send({ type: "command", id: "u1", device_id: "curtain", cap: "position", value: 3 });
    assert.equal((await d2.next("command")).value, 3);
});

// ------------------------------------------------------------------ events

test("events are broadcast with device id and timestamp", async () => {
    const c = await client();
    const d = await device(CURTAIN);
    d.send({ type: "event", level: "warn", message: "End stop", cap: "position", code: "limit" });
    const ev = await c.next("event");
    assert.equal(ev.device_id, "curtain");
    assert.equal(ev.level, "warn");
    assert.equal(ev.code, "limit");
    assert.equal(typeof ev.ts, "number");
});

// ------------------------------------------------------------------ streams

test("stream signaling is routed by sid in both directions", async () => {
    const c = await client();
    const d = await device(ROBOT);

    c.send({ type: "stream-open", id: "o1", device_id: "robot", cap: "camera" });
    const ack = await c.next("ack");
    assert.equal(ack.ok, true);
    const open1 = await d.next("stream-open");
    assert.equal(open1.sid, ack.sid);
    assert.equal(open1.client, c.welcome.client);

    d.send({ type: "signal", sid: ack.sid, data: { type: "offer", sdp: "v=0" } });
    assert.deepEqual((await c.next("signal")).data, { type: "offer", sdp: "v=0" });
    c.send({ type: "signal", sid: ack.sid, data: { type: "answer", sdp: "v=0" } });
    assert.deepEqual((await d.next("signal")).data, { type: "answer", sdp: "v=0" });

    // Re-opening the same camera replaces the old stream.
    c.send({ type: "stream-open", id: "o2", device_id: "robot", cap: "camera" });
    const ack2 = await c.next("ack");
    assert.deepEqual(await d.next("stream-close"), { type: "stream-close", sid: ack.sid, reason: "replaced" });
    assert.equal((await d.next("stream-open")).sid, ack2.sid);

    // The client leaving closes its streams on the device.
    c.ws.close();
    assert.deepEqual(await d.next("stream-close"), { type: "stream-close", sid: ack2.sid, reason: "client-left" });
});

test("stream errors: non-video capability, foreign sid, device going away", async () => {
    const c = await client();
    const other = await client();
    const d = await device(ROBOT);

    c.send({ type: "stream-open", id: "o1", device_id: "robot", cap: "drive" });
    assert.equal((await c.next("ack")).error.code, "not_a_stream");

    c.send({ type: "stream-open", id: "o2", device_id: "robot", cap: "camera" });
    const { sid } = await c.next("ack");
    other.send({ type: "signal", sid, data: {} });
    assert.equal((await other.next("error")).code, "unknown_stream");

    d.ws.close();
    assert.deepEqual(await c.next("stream-close"), { type: "stream-close", sid, reason: "device-offline" });
});

// ------------------------------------------------------------------ heartbeats

test("a device that stops answering pings is dropped", async () => {
    await ctx.close();
    await start({ heartbeatS: 0.1 });

    const c = await client();
    const d = await device(CURTAIN, { wsOpts: { autoPong: false } });
    assert.equal((await c.next("device-offline", 1000)).device_id, "curtain");
    assert.equal((await d.closed).code, 1006);
});

// ------------------------------------------------------------------ routing

test("websocket upgrades on unknown paths are refused", async () => {
    for (const path of ["/", "/ws", "/ws/other"]) {
        await assert.rejects(open(path), /404/, path);
    }
});

test("client upgrades from another site's page are refused", async () => {
    const own = ctx.base.replace("ws://", "http://");
    const host = new URL(own).host;

    // No Origin (non-browser) and the hub's own origin pass.
    (await open("/ws/client")).ws.close();
    (await open("/ws/client", { origin: own })).ws.close();
    // Behind a reverse proxy (tailscale serve): Origin matches X-Forwarded-Host.
    (await open("/ws/client", { origin: "https://pi.tail1234.ts.net", headers: { "X-Forwarded-Host": "pi.tail1234.ts.net" } })).ws.close();

    for (const origin of ["https://evil.example", `https://${host}.evil.example`, "null"]) {
        await assert.rejects(open("/ws/client", { origin }), /403/, origin);
    }

    // Devices are not browser clients; their auth is the token.
    const d = await open("/ws/device", { origin: "https://evil.example" });
    d.ws.close();

    await ctx.close();
    await start({ allowedOrigins: ["https://dashboard.example/"] });
    (await open("/ws/client", { origin: "https://dashboard.example" })).ws.close();
    await assert.rejects(open("/ws/client", { origin: "https://other.example" }), /403/);
});
