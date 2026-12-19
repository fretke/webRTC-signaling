// The MCP endpoint's own connection to the hub: an ordinary /ws/client client over loopback.
// Going through the protocol (instead of reaching into Hub) keeps Hub.ts unchanged and makes AI
// commands look like any other client's (their own `from`, the same validation and acks).
//
// The connection opens lazily on the first request and is reopened by the next request after
// it drops, so a hub restart or a slow start never leaves the endpoint stuck.

import WebSocket from "ws";
import type {
    AckMessage,
    CommandValue,
    DeviceEvent,
    DeviceView,
    HubToClient,
} from "../../shared/protocol";

const CONNECT_TIMEOUT_MS = 3000;
const MAX_EVENTS = 20;
/** Extra wait on top of the hub's own ack timeout, so the hub's answer normally wins. */
const ACK_GRACE_MS = 2000;
const DEFAULT_TIMEOUT_MS = 5000;

interface Pending {
    resolve(ack: AckMessage): void;
    timer: NodeJS.Timeout;
}

export class HubLink {
    private readonly url: () => string;
    private ws: WebSocket | null = null;
    private connecting: Promise<void> | null = null;
    private readonly views = new Map<string, DeviceView>();
    private readonly events = new Map<string, DeviceEvent[]>();
    private readonly pending = new Map<string, Pending>();
    private readonly stateWaiters = new Set<() => void>();
    private counter = 0;
    private closed = false;

    /** `url` is read on each connect, so it can depend on the port the server got. */
    constructor(url: () => string) {
        this.url = url;
    }

    /** Resolves once connected and the device list has arrived. */
    ready(): Promise<void> {
        if (this.closed) return Promise.reject(new Error("hub link closed"));
        if (this.ws?.readyState === WebSocket.OPEN && !this.connecting) return Promise.resolve();
        this.connecting ??= this.connect().finally(() => {
            this.connecting = null;
        });
        return this.connecting;
    }

    private connect(): Promise<void> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(this.url());
            this.ws = ws;
            const timer = setTimeout(() => {
                ws.terminate();
                reject(new Error("hub did not answer"));
            }, CONNECT_TIMEOUT_MS);

            ws.on("message", (data) => {
                let msg: HubToClient;
                try {
                    msg = JSON.parse(data.toString()) as HubToClient;
                } catch {
                    return;
                }
                this.onMessage(msg);
                if (msg.type === "devices") {
                    clearTimeout(timer);
                    resolve();
                }
            });
            ws.on("error", () => {
                // "close" follows and does the cleanup.
            });
            ws.on("close", () => {
                clearTimeout(timer);
                if (this.ws === ws) this.ws = null;
                reject(new Error("hub connection closed"));
                for (const [id, p] of this.pending) {
                    clearTimeout(p.timer);
                    p.resolve({ type: "ack", id, ok: false, error: { code: "disconnected", message: "lost the hub connection" } });
                }
                this.pending.clear();
            });
        });
    }

    private onMessage(msg: HubToClient): void {
        switch (msg.type) {
            case "devices":
                this.views.clear();
                for (const v of msg.devices) this.views.set(v.device.id, v);
                break;
            case "device-online": {
                const { type: _t, ts: _ts, ...view } = msg;
                this.views.set(view.device.id, view);
                break;
            }
            case "device-offline": {
                const v = this.views.get(msg.device_id);
                if (v) v.online = false;
                break;
            }
            case "state": {
                const v = this.views.get(msg.device_id);
                if (!v) break;
                v.state = msg.full ? { ...msg.values } : { ...v.state, ...msg.values };
                v.seq = msg.seq;
                v.boot = msg.boot;
                v.last_seen = msg.ts;
                break;
            }
            case "event": {
                const { type: _t, device_id, ...event } = msg;
                const list = this.events.get(device_id) ?? [];
                list.push(event);
                if (list.length > MAX_EVENTS) list.shift();
                this.events.set(device_id, list);
                break;
            }
            case "ack":
                this.settle(msg.id, msg);
                break;
            case "error":
                if (msg.ref) {
                    this.settle(msg.ref, { type: "ack", id: msg.ref, ok: false, error: { code: msg.code, message: msg.message } });
                }
                break;
        }
        for (const wake of this.stateWaiters) wake();
    }

    private settle(id: string, ack: AckMessage): void {
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve(ack);
    }

    devices(): DeviceView[] {
        return [...this.views.values()];
    }

    device(id: string): DeviceView | undefined {
        return this.views.get(id);
    }

    recentEvents(id: string): DeviceEvent[] {
        return [...(this.events.get(id) ?? [])];
    }

    /** Sends an acked command. Never rejects: failures come back as `ok: false`. */
    async command(deviceId: string, cap: string, value: CommandValue | undefined, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<AckMessage> {
        await this.ready();
        const ws = this.ws;
        const id = `mcp${++this.counter}`;
        if (!ws) return { type: "ack", id, ok: false, error: { code: "disconnected", message: "not connected to the hub" } };
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                resolve({ type: "ack", id, ok: false, error: { code: "timeout", message: "no answer from the hub" } });
            }, timeoutMs + ACK_GRACE_MS);
            this.pending.set(id, { resolve, timer });
            const msg: Record<string, unknown> = { type: "command", id, device_id: deviceId, cap };
            if (value !== undefined) msg.value = value;
            ws.send(JSON.stringify(msg));
        });
    }

    /** Resolves true as soon as `check` holds (checked now and after every hub message), false after `ms`. */
    waitFor(check: () => boolean, ms: number): Promise<boolean> {
        if (check()) return Promise.resolve(true);
        return new Promise((resolve) => {
            const done = (ok: boolean) => {
                clearTimeout(timer);
                this.stateWaiters.delete(wake);
                resolve(ok);
            };
            const wake = () => {
                if (check()) done(true);
            };
            const timer = setTimeout(() => done(false), ms);
            this.stateWaiters.add(wake);
        });
    }

    close(): void {
        this.closed = true;
        this.ws?.terminate();
        this.ws = null;
    }
}
