// The device hub: device registry, state cache, command routing and stream signaling.
// Protocol: docs/PROTOCOL.md; message types: shared/protocol.ts.

import WebSocket from "ws";
import type {
    AckMessage,
    Capability,
    ClientId,
    DeviceDescriptor,
    DeviceEvent,
    DeviceView,
    HubCommandMessage,
    HubToClient,
    HubToDevice,
    ProtoVersion,
    StateValues,
    StreamId,
} from "../../shared/protocol";
import { type Json, isObject, validateDescriptor, validateCommandValue, isWritable, hasState } from "./validate";

export const PROTO: ProtoVersion = 1;
const MAX_EVENTS = 50;
const MAX_MSG_ID = 64;
const MAX_EVENT_MESSAGE = 500;
const DEFAULT_TIMEOUT_MS = 5000;
const EVENT_LEVELS = new Set(["info", "warn", "error"]);

export const CLOSE = {
    PROTOCOL: 4000,
    UNAUTHORIZED: 4001,
    UNSUPPORTED_PROTO: 4002,
    INVALID_DESCRIPTOR: 4003,
    REPLACED: 4009,
    HELLO_TIMEOUT: 4010,
} as const;

export type Logger = Pick<Console, "log" | "warn">;
export type Authorizer = (deviceId: string, token: unknown) => boolean;

export interface HubOptions {
    /** Ping interval; peers silent for 2× this are dropped. Default 10. */
    heartbeatS?: number;
    /** Devices must send `hello` within this time. Default 5000. */
    helloTimeoutMs?: number;
    /** Device token check. Default: accept everything. */
    authorize?: Authorizer;
    logger?: Logger;
}

/** A message from the wire: a JSON object with a string `type`, otherwise untrusted. */
type Incoming = Json & { type: string };

interface Connection {
    ws: WebSocket;
    kind: "device" | "client";
    lastActivity: number;
    /** Devices: set once `hello` is accepted. */
    deviceId?: string;
    /** Devices: a newer connection took over this device id; ignore this one. */
    replaced?: boolean;
    clientId?: ClientId;
}

interface DeviceRecord {
    id: string;
    descriptor: DeviceDescriptor;
    caps: Map<string, Capability>;
    conn: Connection | null;
    boot: string | null;
    seq: number;
    state: StateValues;
    lastSeen: number | null;
    events: DeviceEvent[];
}

interface Client {
    id: ClientId;
    ws: WebSocket;
    streams: Set<StreamId>;
}

interface Stream {
    sid: StreamId;
    clientId: ClientId;
    deviceId: string;
    cap: string;
}

interface PendingCommand {
    deviceId: string;
    clientId: ClientId;
    clientMsgId: string;
    timer: NodeJS.Timeout;
}

const isMsgId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_MSG_ID;
const isSeq = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const optString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export class Hub {
    readonly heartbeatS: number;
    private readonly helloTimeoutMs: number;
    private readonly authorize: Authorizer;
    private readonly logger: Logger;

    private readonly devices = new Map<string, DeviceRecord>();
    private readonly clients = new Map<ClientId, Client>();
    private readonly streams = new Map<StreamId, Stream>();
    private readonly pending = new Map<string, PendingCommand>();
    private readonly connections = new Set<Connection>();
    private counter = 0;
    private readonly heartbeatTimer: NodeJS.Timeout;

    constructor({ heartbeatS = 10, helloTimeoutMs = 5000, authorize = () => true, logger = console }: HubOptions = {}) {
        this.heartbeatS = heartbeatS;
        this.helloTimeoutMs = helloTimeoutMs;
        this.authorize = authorize;
        this.logger = logger;
        this.heartbeatTimer = setInterval(() => this.heartbeat(), heartbeatS * 1000);
        this.heartbeatTimer.unref();
    }

    // ---------------------------------------------------------------- helpers

    private nextId(prefix: string): string {
        this.counter += 1;
        return prefix + this.counter.toString(36);
    }

    private send(ws: WebSocket | undefined, payload: HubToDevice | HubToClient): void {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    }

    private sendToDevice(rec: DeviceRecord | undefined, payload: HubToDevice): void {
        this.send(rec?.conn?.ws, payload);
    }

    private sendToClient(clientId: ClientId, payload: HubToClient): void {
        this.send(this.clients.get(clientId)?.ws, payload);
    }

    private broadcast(payload: HubToClient): void {
        const data = JSON.stringify(payload);
        for (const client of this.clients.values()) {
            if (client.ws.readyState === WebSocket.OPEN) client.ws.send(data);
        }
    }

    private track(ws: WebSocket, kind: Connection["kind"]): Connection {
        const conn: Connection = { ws, kind, lastActivity: Date.now() };
        const touch = () => { conn.lastActivity = Date.now(); };
        ws.on("message", touch);
        ws.on("pong", touch);
        ws.on("error", (err) => this.logger.warn(`[hub] ${kind} socket error: ${err.message}`));
        this.connections.add(conn);
        return conn;
    }

    private heartbeat(): void {
        const now = Date.now();
        const limit = 2 * this.heartbeatS * 1000;
        for (const conn of this.connections) {
            if (now - conn.lastActivity > limit) {
                this.logger.warn(`[hub] ${conn.kind} ${conn.deviceId ?? conn.clientId ?? "?"} missed heartbeats, dropping`);
                conn.ws.terminate();
            } else if (conn.ws.readyState === WebSocket.OPEN) {
                conn.ws.ping();
            }
        }
    }

    private parse(raw: WebSocket.RawData, isBinary: boolean): Incoming | null {
        if (isBinary) return null;
        try {
            const msg: unknown = JSON.parse(raw.toString());
            return isObject(msg) && typeof msg.type === "string" ? (msg as Incoming) : null;
        } catch {
            return null;
        }
    }

    private deviceView(rec: DeviceRecord): DeviceView {
        return {
            device: rec.descriptor,
            online: rec.conn !== null,
            boot: rec.boot,
            seq: rec.seq,
            state: rec.state,
            last_seen: rec.lastSeen,
        };
    }

    devicesSnapshot(): DeviceView[] {
        return [...this.devices.values()].map((rec) => this.deviceView(rec));
    }

    // ---------------------------------------------------------------- devices

    attachDevice(ws: WebSocket): void {
        const conn = this.track(ws, "device");
        const helloTimer = setTimeout(() => ws.close(CLOSE.HELLO_TIMEOUT, "hello timeout"), this.helloTimeoutMs);

        ws.on("message", (raw, isBinary) => {
            if (conn.replaced) return; // a newer connection owns this device id now
            const msg = this.parse(raw, isBinary);
            if (!msg) return ws.close(CLOSE.PROTOCOL, "expected a JSON object with a type");
            if (!conn.deviceId) {
                if (msg.type !== "hello") return ws.close(CLOSE.PROTOCOL, "expected hello");
                clearTimeout(helloTimer);
                return this.onHello(conn, msg);
            }
            const rec = this.devices.get(conn.deviceId);
            if (rec) this.onDeviceMessage(rec, msg);
        });

        ws.on("close", () => {
            clearTimeout(helloTimer);
            this.connections.delete(conn);
            this.onDeviceClose(conn);
        });
    }

    private onHello(conn: Connection, msg: Incoming): void {
        const { ws } = conn;
        const reject = (code: number, message: string) => {
            this.send(ws, { type: "error", code: "rejected", message });
            ws.close(code, message.slice(0, 120));
        };

        if (msg.proto !== PROTO) return reject(CLOSE.UNSUPPORTED_PROTO, `unsupported proto, hub speaks ${PROTO}`);
        const result = validateDescriptor(msg.device);
        if (!result.ok) return reject(CLOSE.INVALID_DESCRIPTOR, result.error);
        if (!isMsgId(msg.boot)) return reject(CLOSE.PROTOCOL, "boot must be a string of 1..64 chars");
        const desc = result.descriptor;
        if (!this.authorize(desc.id, msg.token)) return reject(CLOSE.UNAUTHORIZED, "unauthorized");

        let rec = this.devices.get(desc.id);
        if (rec?.conn) {
            // Same device id already connected: the newer connection wins (§5.1).
            const old = rec.conn;
            old.replaced = true;
            rec.conn = null;
            this.endDeviceSession(rec, "device-reconnected");
            old.ws.close(CLOSE.REPLACED, "replaced by a newer connection");
            this.logger.log(`[hub] device ${desc.id} replaced its old connection`);
        }

        const caps = new Map(desc.capabilities.map((c) => [c.id, c]));
        if (!rec) {
            rec = { id: desc.id, descriptor: desc, caps, conn: null, boot: null, seq: 0, state: {}, lastSeen: null, events: [] };
            this.devices.set(desc.id, rec);
        }
        rec.descriptor = desc;
        rec.caps = caps;
        if (rec.boot !== msg.boot) {
            // Rebooted (or first contact): forget the old state and counter (§5.5).
            rec.boot = msg.boot;
            rec.seq = 0;
            rec.state = {};
        } else {
            rec.state = this.filterValues(rec, rec.state);
        }
        rec.conn = conn;
        rec.lastSeen = Date.now();
        conn.deviceId = desc.id;

        this.send(ws, { type: "welcome", proto: PROTO, heartbeat_s: this.heartbeatS, ts: Date.now() });
        this.broadcast({ type: "device-online", ...this.deviceView(rec), ts: Date.now() });
        this.logger.log(`[hub] device ${desc.id} online (${desc.capabilities.length} capabilities, boot ${msg.boot})`);
    }

    private onDeviceClose(conn: Connection): void {
        if (!conn.deviceId || conn.replaced) return;
        const rec = this.devices.get(conn.deviceId);
        if (!rec || rec.conn !== conn) return;
        rec.conn = null;
        rec.lastSeen = Date.now();
        this.endDeviceSession(rec, "device-offline");
        this.broadcast({ type: "device-offline", device_id: rec.id, ts: Date.now() });
        this.logger.log(`[hub] device ${rec.id} offline`);
    }

    /** Fails the device's in-flight commands and closes its streams. */
    private endDeviceSession(rec: DeviceRecord, reason: string): void {
        for (const [hid, p] of this.pending) {
            if (p.deviceId !== rec.id) continue;
            clearTimeout(p.timer);
            this.pending.delete(hid);
            this.sendToClient(p.clientId, {
                type: "ack", id: p.clientMsgId, ok: false,
                error: { code: "offline", message: "device disconnected before acknowledging" },
            });
        }
        for (const stream of [...this.streams.values()]) {
            if (stream.deviceId === rec.id) this.closeStream(stream.sid, "client", reason);
        }
    }

    /** Keeps only values for known capabilities that carry state. */
    private filterValues(rec: DeviceRecord, values: Json): StateValues {
        const out: StateValues = {};
        for (const [key, value] of Object.entries(values)) {
            const cap = rec.caps.get(key);
            if (cap && hasState(cap)) out[key] = value as StateValues[string];
        }
        return out;
    }

    private onDeviceMessage(rec: DeviceRecord, msg: Incoming): void {
        rec.lastSeen = Date.now();
        switch (msg.type) {
            case "state":
                return this.onDeviceState(rec, msg);
            case "ack":
                return this.onDeviceAck(rec, msg);
            case "event":
                return this.onDeviceEvent(rec, msg);
            case "signal": {
                const stream = this.streams.get(String(msg.sid));
                if (stream && stream.deviceId === rec.id) {
                    this.sendToClient(stream.clientId, { type: "signal", sid: stream.sid, data: msg.data as never });
                }
                return;
            }
            case "stream-close": {
                const stream = this.streams.get(String(msg.sid));
                if (stream && stream.deviceId === rec.id) {
                    this.closeStream(stream.sid, "client", optString(msg.reason) ?? "device-closed");
                }
                return;
            }
            default:
                if (msg.id !== undefined) {
                    this.sendToDevice(rec, { type: "error", ref: String(msg.id), code: "unknown_type", message: `unknown type ${msg.type}` });
                }
        }
    }

    private onDeviceState(rec: DeviceRecord, msg: Incoming): void {
        const { seq, values } = msg;
        if (!Number.isInteger(seq) || (seq as number) < 1 || !isObject(values)) {
            return this.sendToDevice(rec, {
                type: "error", code: "invalid_message", message: "state needs an integer seq >= 1 and a values object",
            });
        }
        if ((seq as number) <= rec.seq) return; // stale (§5.5)

        const filtered = this.filterValues(rec, values);
        const full = msg.full === true;
        rec.state = full ? filtered : { ...rec.state, ...filtered };
        rec.seq = seq as number;
        this.broadcast({
            type: "state", device_id: rec.id, boot: rec.boot ?? "", seq: rec.seq, full, values: filtered, ts: Date.now(),
        });
    }

    private onDeviceAck(rec: DeviceRecord, msg: Incoming): void {
        const hid = String(msg.id);
        const p = this.pending.get(hid);
        if (!p || p.deviceId !== rec.id) return; // unknown or already timed out
        clearTimeout(p.timer);
        this.pending.delete(hid);

        const ack: AckMessage = { type: "ack", id: p.clientMsgId, ok: msg.ok === true };
        if (isSeq(msg.seq)) ack.seq = msg.seq;
        if (!ack.ok) {
            const err = msg.error;
            ack.error = isObject(err) && typeof err.code === "string"
                ? { code: err.code, message: optString(err.message) }
                : { code: "fault" };
        }
        this.sendToClient(p.clientId, ack);
    }

    private onDeviceEvent(rec: DeviceRecord, msg: Incoming): void {
        const event: DeviceEvent = {
            level: EVENT_LEVELS.has(msg.level as string) ? (msg.level as DeviceEvent["level"]) : "info",
            message: (optString(msg.message) ?? "").slice(0, MAX_EVENT_MESSAGE),
            ts: Date.now(),
        };
        const cap = optString(msg.cap);
        const code = optString(msg.code);
        if (cap) event.cap = cap;
        if (code) event.code = code;
        rec.events.push(event);
        if (rec.events.length > MAX_EVENTS) rec.events.shift();
        this.broadcast({ type: "event", device_id: rec.id, ...event });
    }

    // ---------------------------------------------------------------- clients

    attachClient(ws: WebSocket): void {
        const conn = this.track(ws, "client");
        const client: Client = { id: this.nextId("c"), ws, streams: new Set() };
        conn.clientId = client.id;
        this.clients.set(client.id, client);

        this.send(ws, { type: "welcome", proto: PROTO, client: client.id, heartbeat_s: this.heartbeatS, ts: Date.now() });
        this.send(ws, { type: "devices", devices: this.devicesSnapshot() });

        ws.on("message", (raw, isBinary) => {
            const msg = this.parse(raw, isBinary);
            if (!msg) return this.send(ws, { type: "error", code: "invalid_message", message: "expected a JSON object with a type" });
            this.onClientMessage(client, msg);
        });

        ws.on("close", () => {
            this.connections.delete(conn);
            this.clients.delete(client.id);
            for (const sid of [...client.streams]) this.closeStream(sid, "device", "client-left");
        });
    }

    private onClientMessage(client: Client, msg: Incoming): void {
        switch (msg.type) {
            case "command":
                return this.onClientCommand(client, msg);
            case "stream-open":
                return this.onClientStreamOpen(client, msg);
            case "signal": {
                const stream = this.streams.get(String(msg.sid));
                if (!stream || stream.clientId !== client.id) {
                    return this.send(client.ws, { type: "error", code: "unknown_stream", message: `no stream ${String(msg.sid)}` });
                }
                return this.sendToDevice(this.devices.get(stream.deviceId), { type: "signal", sid: stream.sid, data: msg.data as never });
            }
            case "stream-close": {
                const stream = this.streams.get(String(msg.sid));
                if (stream && stream.clientId === client.id) {
                    this.closeStream(stream.sid, "device", optString(msg.reason) ?? "client-closed");
                }
                return;
            }
            default:
                if (msg.id !== undefined) {
                    this.send(client.ws, { type: "error", ref: String(msg.id), code: "unknown_type", message: `unknown type ${msg.type}` });
                }
        }
    }

    private onClientCommand(client: Client, msg: Incoming): void {
        const clientMsgId = msg.id;
        if (clientMsgId !== undefined && !isMsgId(clientMsgId)) {
            return this.send(client.ws, { type: "error", code: "invalid_message", message: `id must be a string of 1..${MAX_MSG_ID} chars` });
        }
        const fail = (code: "unknown_device" | "offline" | "unknown_cap" | "not_writable" | "invalid_value", message: string) =>
            this.send(client.ws, clientMsgId !== undefined
                ? { type: "ack", id: clientMsgId, ok: false, error: { code, message } }
                : { type: "error", code, message });

        const rec = this.devices.get(String(msg.device_id));
        if (!rec) return fail("unknown_device", `no device ${String(msg.device_id)}`);
        if (!rec.conn) return fail("offline", `${rec.id} is offline`);
        const cap = rec.caps.get(String(msg.cap));
        if (!cap) return fail("unknown_cap", `${rec.id} has no capability ${String(msg.cap)}`);
        if (!isWritable(cap)) return fail("not_writable", `${cap.id} does not accept commands`);
        const valueErr = validateCommandValue(cap, msg.value);
        if (valueErr) return fail("invalid_value", valueErr);
        const seq = msg.seq;
        if (seq !== undefined && !isSeq(seq)) return fail("invalid_value", "seq must be a non-negative integer");

        const out: HubCommandMessage = { type: "command", from: client.id, cap: cap.id };
        if (clientMsgId !== undefined) out.id = this.nextId("h");
        if (msg.value !== undefined && msg.value !== null) out.value = msg.value as HubCommandMessage["value"];
        if (seq !== undefined) out.seq = seq;

        if (out.id !== undefined && clientMsgId !== undefined) {
            const hid = out.id;
            const timeoutMs = cap.timeout_ms ?? DEFAULT_TIMEOUT_MS;
            const timer = setTimeout(() => {
                this.pending.delete(hid);
                this.sendToClient(client.id, {
                    type: "ack", id: clientMsgId, ok: false,
                    error: { code: "timeout", message: `no ack from ${rec.id} within ${timeoutMs} ms` },
                });
            }, timeoutMs);
            this.pending.set(hid, { deviceId: rec.id, clientId: client.id, clientMsgId, timer });
        }
        this.sendToDevice(rec, out);
    }

    private onClientStreamOpen(client: Client, msg: Incoming): void {
        const id = msg.id;
        if (!isMsgId(id)) {
            return this.send(client.ws, { type: "error", code: "invalid_message", message: "stream-open needs an id" });
        }
        const fail = (code: string, message: string) => this.send(client.ws, { type: "ack", id, ok: false, error: { code, message } });

        const rec = this.devices.get(String(msg.device_id));
        if (!rec) return fail("unknown_device", `no device ${String(msg.device_id)}`);
        if (!rec.conn) return fail("offline", `${rec.id} is offline`);
        const cap = rec.caps.get(String(msg.cap));
        if (!cap) return fail("unknown_cap", `${rec.id} has no capability ${String(msg.cap)}`);
        if (cap.type !== "video") return fail("not_a_stream", `${cap.id} is not a video capability`);

        // One stream per client, device and capability: a repeat open replaces the old one.
        for (const sid of [...client.streams]) {
            const s = this.streams.get(sid);
            if (s && s.deviceId === rec.id && s.cap === cap.id) this.closeStream(sid, "device", "replaced");
        }

        const stream: Stream = { sid: this.nextId("s"), clientId: client.id, deviceId: rec.id, cap: cap.id };
        this.streams.set(stream.sid, stream);
        client.streams.add(stream.sid);

        this.send(client.ws, { type: "ack", id, ok: true, sid: stream.sid });
        this.sendToDevice(rec, { type: "stream-open", sid: stream.sid, cap: cap.id, client: client.id });
    }

    /** Removes a stream and tells `notify` that it ended. */
    private closeStream(sid: StreamId, notify: "client" | "device", reason: string): void {
        const stream = this.streams.get(sid);
        if (!stream) return;
        this.streams.delete(sid);
        this.clients.get(stream.clientId)?.streams.delete(sid);

        const payload = { type: "stream-close", sid, reason } as const;
        if (notify === "client") this.sendToClient(stream.clientId, payload);
        else this.sendToDevice(this.devices.get(stream.deviceId), payload);
    }

    // ---------------------------------------------------------------- lifecycle

    close(): void {
        clearInterval(this.heartbeatTimer);
        for (const p of this.pending.values()) clearTimeout(p.timer);
        this.pending.clear();
        for (const conn of this.connections) conn.ws.terminate();
    }
}
