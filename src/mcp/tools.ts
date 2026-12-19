// The MCP tools: generic over capability types, so every device (today's and future ones) is
// covered without per-device code. Output is short plain text that small local models read well.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Capability, CommandValue, DeviceView, StateValue } from "../../shared/protocol";
import { hasState, isWritable, validateCommandValue } from "../hub/validate";
import type { HubLink } from "./HubLink";
import type { Logger } from "../hub/Hub";

/** How long set_capability waits for the state to show the new value after the ack. */
const SETTLE_MS = 2000;
/** Capability types an AI may not command: vector2 needs a steady stream with dead-man timeouts. */
const AI_BLOCKED = new Set(["vector2"]);

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }], isError: true });

function fmtValue(v: StateValue | undefined): string {
    if (v === undefined) return "unknown";
    if (typeof v === "object") return `{x: ${v.x}, y: ${v.y}}`;
    return String(v);
}

function capLine(c: Capability, state: DeviceView["state"]): string {
    const label = c.label ? ` "${c.label}"` : "";
    let shape: string;
    switch (c.type) {
        case "range":
            shape = `range ${c.min}..${c.max}${c.step ? ` step ${c.step}` : ""}${c.unit ? ` ${c.unit}` : ""}`;
            break;
        case "enum":
            shape = `enum [${c.options.map((o) => o.value).join(", ")}]`;
            break;
        case "sensor":
            shape = `sensor ${c.value_type}${c.unit ? ` ${c.unit}` : ""}`;
            break;
        case "color":
            shape = 'color "#rrggbb"';
            break;
        default:
            shape = c.type;
    }
    const blocked = AI_BLOCKED.has(c.type) || c.type === "video";
    const value = hasState(c) && !blocked ? ` = ${fmtValue(state[c.id])}` : "";
    const access = blocked
        ? " (not available to AI)"
        : isWritable(c) ? " (settable)" : " (read-only)";
    return `  - ${c.id}${label}: ${shape}${value}${access}`;
}

function deviceSummary(v: DeviceView): string {
    const d = v.device;
    const meta = [d.model, d.hardware].filter(Boolean).join(", ");
    return `${d.id} "${d.name}"${meta ? ` (${meta})` : ""}: ${v.online ? "online" : "OFFLINE"}`;
}

function deviceBlock(v: DeviceView): string {
    return [deviceSummary(v), ...v.device.capabilities.map((c) => capLine(c, v.state))].join("\n");
}

/**
 * The devices the AI may see: all of them except the excluded ids (HUB_MCP_EXCLUDE), which are
 * treated as if they did not exist, e.g. a gate opener that only people should operate.
 */
function visibleDevices(link: HubLink, excluded: ReadonlySet<string>): DeviceView[] {
    return link.devices().filter((v) => !excluded.has(v.device.id));
}

/** Finds a visible device by id, or by name (case-insensitive) since models sometimes use the name. */
function findDevice(link: HubLink, excluded: ReadonlySet<string>, idOrName: string): DeviceView | undefined {
    const key = idOrName.trim();
    return visibleDevices(link, excluded).find((v) => v.device.id === key)
        ?? visibleDevices(link, excluded).find((v) => v.device.name.toLowerCase() === key.toLowerCase());
}

/**
 * Small models often send "50" for a number or "on" for a boolean; turn obvious cases into the
 * type the capability takes. Anything unclear is left alone and fails validation with a message.
 */
function coerce(c: Capability, v: unknown): unknown {
    if (c.type === "range" && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
    if (c.type === "toggle" && typeof v === "string") {
        const s = v.trim().toLowerCase();
        if (["true", "on", "1", "yes"].includes(s)) return true;
        if (["false", "off", "0", "no"].includes(s)) return false;
    }
    if (c.type === "toggle" && typeof v === "number" && (v === 0 || v === 1)) return v === 1;
    if (c.type === "color" && typeof v === "string") {
        const s = v.trim().toLowerCase();
        return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : s;
    }
    if (c.type === "enum" && typeof v === "string") {
        const s = v.trim();
        return c.options.find((o) => o.value.toLowerCase() === s.toLowerCase() || o.label?.toLowerCase() === s.toLowerCase())?.value ?? s;
    }
    if (c.type === "action" && (v === "" || v === null)) return undefined;
    return v;
}

const sameValue = (c: Capability, a: StateValue | undefined, b: unknown) =>
    c.type === "color" && typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

export function registerTools(server: McpServer, link: HubLink, logger: Logger, excluded: ReadonlySet<string> = new Set()): void {
    server.registerTool("list_devices", {
        title: "List devices",
        description:
            "Lists every device connected to the home hub: whether it is online, and each capability with its type, "
            + "allowed values, current value and whether it can be set. Call this first to learn device and capability ids.",
        annotations: { readOnlyHint: true },
    }, async () => {
        await link.ready();
        const views = visibleDevices(link, excluded);
        if (views.length === 0) return text("No devices are known to the hub.");
        return text(views.map(deviceBlock).join("\n\n"));
    });

    server.registerTool("get_device", {
        title: "Get device",
        description: "Shows one device in detail: its capabilities with current values, plus its recent events (newest last).",
        inputSchema: { device_id: z.string().describe("Device id from list_devices") },
        annotations: { readOnlyHint: true },
    }, async ({ device_id }) => {
        await link.ready();
        const v = findDevice(link, excluded, device_id);
        if (!v) return fail(`No device "${device_id}". Call list_devices for the ids.`);
        const lines = [deviceBlock(v)];
        if (v.device.fw) lines.push(`firmware: ${v.device.fw}`);
        if (v.last_seen) lines.push(`last seen: ${new Date(v.last_seen).toISOString()}`);
        const events = link.recentEvents(v.device.id);
        lines.push(events.length
            ? "recent events:\n" + events.map((e) => `  - ${new Date(e.ts).toISOString()} ${e.level}: ${e.message}${e.cap ? ` (${e.cap})` : ""}`).join("\n")
            : "recent events: none since the hub started");
        return text(lines.join("\n"));
    });

    server.registerTool("set_capability", {
        title: "Set capability",
        description:
            "Changes a device: sets a toggle (true/false), a range (number within its limits), an enum (one of its options), "
            + 'a color ("#rrggbb"), or triggers an action (no value). Waits for the device to accept and reports the resulting value.',
        inputSchema: {
            device_id: z.string().describe("Device id from list_devices"),
            capability: z.string().describe("Capability id from list_devices"),
            value: z.union([z.string(), z.number(), z.boolean()]).optional().describe("The new value; leave out for an action"),
        },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, async ({ device_id, capability, value }) => {
        await link.ready();
        const v = findDevice(link, excluded, device_id);
        if (!v) return fail(`No device "${device_id}". Call list_devices for the ids.`);
        const id = v.device.id;
        const cap = v.device.capabilities.find((c) => c.id === capability.trim());
        if (!cap) return fail(`${id} has no capability "${capability}". It has: ${v.device.capabilities.map((c) => c.id).join(", ")}.`);
        if (AI_BLOCKED.has(cap.type)) return fail(`${id}.${cap.id} (${cap.type}) cannot be controlled through this tool.`);
        if (!isWritable(cap)) return fail(`${id}.${cap.id} is read-only.`);
        if (!v.online) return fail(`${id} is offline.`);

        const val = coerce(cap, value);
        const err = validateCommandValue(cap, val);
        if (err) return fail(`Invalid value for ${id}.${cap.id}: ${err}.`);

        const ack = await link.command(id, cap.id, val as CommandValue | undefined, cap.timeout_ms);
        const shown = val === undefined ? "(action)" : JSON.stringify(val);
        logger.log(`[mcp] ${id}.${cap.id} = ${shown} → ${ack.ok ? "ok" : ack.error?.code ?? "failed"}`);
        if (!ack.ok) {
            return fail(`${id} refused ${cap.id}: ${ack.error?.message ?? ack.error?.code ?? "unknown error"}.`);
        }
        if (!hasState(cap)) return text(`Done: triggered ${id}.${cap.id}.`);

        const reached = await link.waitFor(() => sameValue(cap, link.device(id)?.state[cap.id], val), SETTLE_MS);
        const now = fmtValue(link.device(id)?.state[cap.id]);
        return text(reached
            ? `Done: ${id}.${cap.id} is now ${now}.`
            : `Accepted: ${id}.${cap.id} is ${now} so far (the device may still be changing to ${fmtValue(val as StateValue)}).`);
    });
}
