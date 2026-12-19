// End-to-end tests of the /mcp endpoint: a real hub, a fake device over /ws/device, and the MCP
// SDK's own client over HTTP. Run: npm test

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHubServer, type HubServer, type HubServerOptions } from "../src/hub/server";
import type { DeviceDescriptor } from "../shared/protocol";

const quiet = { log() {}, warn() {} };
const TOKEN = "test-token";

const LAMP: DeviceDescriptor = {
    id: "lamp",
    name: "Desk lamp",
    model: "test.lamp",
    capabilities: [
        { id: "power", type: "toggle" },
        { id: "level", type: "range", min: 0, max: 100, unit: "%" },
        { id: "tint", type: "color" },
        { id: "mode", type: "enum", options: [{ value: "warm", label: "Warm" }, { value: "cold" }] },
        { id: "blink", type: "action" },
        { id: "jammed", type: "range", min: 0, max: 10 }, // the device refuses every command here
        { id: "drive", type: "vector2", deadman_ms: 500 },
        { id: "temp", type: "sensor", value_type: "number", unit: "°C" },
    ],
};

let ctx: HubServer & { base: string };
let device: WebSocket | null;

async function start(opts: HubServerOptions = {}) {
    const hub = createHubServer({ logger: quiet, mcpToken: TOKEN, ...opts });
    await new Promise<void>((resolve) => hub.server.listen(0, "127.0.0.1", resolve));
    const { port } = hub.server.address() as { port: number };
    ctx = { ...hub, base: `127.0.0.1:${port}` };
}

/** A minimal device that applies every command except `jammed` and reports the new state. */
function connectLamp(): Promise<void> {
    return new Promise((resolve) => {
        const ws = new WebSocket(`ws://${ctx.base}/ws/device`);
        device = ws;
        const state: Record<string, unknown> = { power: false, level: 10, tint: "#000000", mode: "warm", jammed: 0, temp: 21.5 };
        let seq = 0;
        ws.on("open", () => ws.send(JSON.stringify({ type: "hello", proto: 1, boot: "b1", device: LAMP })));
        ws.on("message", (data) => {
            const m = JSON.parse(data.toString());
            if (m.type === "welcome") {
                ws.send(JSON.stringify({ type: "state", seq: ++seq, full: true, values: state }));
                resolve();
            }
            if (m.type !== "command") return;
            if (m.cap === "jammed") {
                ws.send(JSON.stringify({ type: "ack", id: m.id, ok: false, seq, error: { code: "jammed", message: "motor is stuck" } }));
                return;
            }
            ws.send(JSON.stringify({ type: "ack", id: m.id, ok: true, seq }));
            if (m.cap === "blink") {
                ws.send(JSON.stringify({ type: "event", level: "info", message: "blinked", cap: "blink" }));
            } else {
                ws.send(JSON.stringify({ type: "state", seq: ++seq, values: { [m.cap]: m.value } }));
            }
        });
    });
}

async function mcp(token: string | null = TOKEN): Promise<Client> {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const transport = new StreamableHTTPClientTransport(new URL(`http://${ctx.base}/mcp`), { requestInit: { headers } });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as { type: string; text: string }[];
    return { text: content.map((c) => c.text).join("\n"), isError: res.isError === true };
}

beforeEach(async () => {
    device = null;
    await start();
});

afterEach(async () => {
    device?.terminate();
    await ctx.close();
});

test("lists the three tools", async () => {
    const client = await mcp();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["get_device", "list_devices", "set_capability"]);
    await client.close();
});

test("list_devices shows capabilities, values and what the AI may set", async () => {
    await connectLamp();
    const client = await mcp();
    const { text } = await call(client, "list_devices");
    assert.match(text, /lamp "Desk lamp" \(test\.lamp\): online/);
    assert.match(text, /level: range 0\.\.100 % = 10 \(settable\)/);
    assert.match(text, /mode: enum \[warm, cold\] = warm/);
    assert.match(text, /temp: sensor number °C = 21\.5 \(read-only\)/);
    assert.match(text, /drive: vector2 \(not available to AI\)/);
    await client.close();
});

test("set_capability applies values and reports the new state", async () => {
    await connectLamp();
    const client = await mcp();
    for (const [cap, value, shown] of [
        ["power", true, "true"],
        ["level", 55, "55"],
        ["tint", "#FF8800", "#ff8800"],
        ["mode", "cold", "cold"],
    ] as const) {
        const r = await call(client, "set_capability", { device_id: "lamp", capability: cap, value });
        assert.equal(r.isError, false, r.text);
        assert.equal(r.text, `Done: lamp.${cap} is now ${shown}.`);
    }
    await client.close();
});

test("set_capability coerces what small models typically send", async () => {
    await connectLamp();
    const client = await mcp();
    assert.match((await call(client, "set_capability", { device_id: "Desk lamp", capability: "level", value: "40" })).text, /level is now 40/);
    assert.match((await call(client, "set_capability", { device_id: "lamp", capability: "power", value: "on" })).text, /power is now true/);
    assert.match((await call(client, "set_capability", { device_id: "lamp", capability: "mode", value: "Warm" })).text, /mode is now warm/);
    assert.match((await call(client, "set_capability", { device_id: "lamp", capability: "tint", value: "00ff00" })).text, /tint is now #00ff00/);
    await client.close();
});

test("actions are triggered and their events show in get_device", async () => {
    await connectLamp();
    const client = await mcp();
    assert.equal((await call(client, "set_capability", { device_id: "lamp", capability: "blink" })).text, "Done: triggered lamp.blink.");
    const { text } = await call(client, "get_device", { device_id: "lamp" });
    assert.match(text, /info: blinked \(blink\)/);
    await client.close();
});

test("set_capability errors: bad value, unknown ids, read-only, vector2, device refusal, offline", async () => {
    await connectLamp();
    const client = await mcp();
    const cases: [Record<string, unknown>, RegExp][] = [
        [{ device_id: "lamp", capability: "level", value: 150 }, /value must be 0\.\.100/],
        [{ device_id: "nope", capability: "level", value: 1 }, /No device "nope"/],
        [{ device_id: "lamp", capability: "nope", value: 1 }, /has no capability "nope"/],
        [{ device_id: "lamp", capability: "temp", value: 1 }, /read-only/],
        [{ device_id: "lamp", capability: "drive", value: 1 }, /cannot be controlled/],
        [{ device_id: "lamp", capability: "jammed", value: 3 }, /refused jammed: motor is stuck/],
    ];
    for (const [args, expected] of cases) {
        const r = await call(client, "set_capability", args);
        assert.equal(r.isError, true, JSON.stringify(args));
        assert.match(r.text, expected);
    }

    device!.close();
    const link = await mcp();
    // Wait until the hub has seen the device go.
    for (let i = 0; i < 50 && !(await call(link, "list_devices")).text.includes("OFFLINE"); i++) {
        await new Promise((r) => setTimeout(r, 20));
    }
    const r = await call(link, "set_capability", { device_id: "lamp", capability: "level", value: 5 });
    assert.equal(r.isError, true);
    assert.match(r.text, /lamp is offline/);
    await client.close();
    await link.close();
});

test("excluded devices are invisible and uncontrollable through MCP", async () => {
    await ctx.close();
    await start({ mcpExclude: ["lamp"] });
    await connectLamp();
    const client = await mcp();
    assert.equal((await call(client, "list_devices")).text, "No devices are known to the hub.");
    for (const device_id of ["lamp", "Desk lamp"]) {
        const got = await call(client, "get_device", { device_id });
        assert.equal(got.isError, true);
        assert.match(got.text, /No device/);
        const set = await call(client, "set_capability", { device_id, capability: "blink" });
        assert.equal(set.isError, true);
        assert.match(set.text, /No device/);
    }
    // People still see it on the dashboard API.
    const res = await fetch(`http://${ctx.base}/api/devices`);
    assert.match(await res.text(), /"lamp"/);
    await client.close();
});

test("a missing or wrong token gets 401", async () => {
    for (const token of [null, "wrong"]) {
        const res = await fetch(`http://${ctx.base}/mcp`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(res.status, 401);
    }
});

test("without a token configured, /mcp does not exist", async () => {
    await ctx.close();
    await start({ mcpToken: undefined });
    const res = await fetch(`http://${ctx.base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: "{}",
    });
    assert.equal(res.status, 404);
});
