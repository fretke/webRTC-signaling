// Validation of device descriptors and command values (docs/PROTOCOL.md §3, §4, §6.2).
// Every validator returns null when valid, or a human-readable error string.

import type { Capability, DeviceDescriptor, Vector2 } from "../../shared/protocol";

export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_CAPABILITIES = 32;
const SENSOR_VALUE_TYPES: readonly unknown[] = ["number", "bool", "string"];

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
export const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPositive = (v: unknown): v is number => isNumber(v) && v > 0;
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const isVector2 = (v: unknown): v is Vector2 => isObject(v) && isNumber(v.x) && isNumber(v.y);

function optionalString(obj: Json, field: string): string | null {
    return obj[field] === undefined || typeof obj[field] === "string" ? null : `${field} must be a string`;
}

function validateCapability(c: unknown): string | null {
    if (!isObject(c)) return "must be an object";
    if (typeof c.id !== "string" || !ID_RE.test(c.id)) return "id must match [a-z0-9][a-z0-9_-]{0,31}";
    if (typeof c.type !== "string" || !c.type) return "type is required";
    for (const field of ["label", "group"]) {
        const err = optionalString(c, field);
        if (err) return err;
    }
    if (c.writable !== undefined && typeof c.writable !== "boolean") return "writable must be a boolean";
    if (c.timeout_ms !== undefined && !(isPositive(c.timeout_ms) && c.timeout_ms <= 60000)) {
        return "timeout_ms must be 1..60000";
    }

    // Unknown types are accepted (forward compatibility); clients show a placeholder.
    switch (c.type) {
        case "range":
            if (!isNumber(c.min) || !isNumber(c.max) || c.min >= c.max) return "range needs numeric min < max";
            if (c.step !== undefined && !isPositive(c.step)) return "step must be > 0";
            break;
        case "enum":
            if (!Array.isArray(c.options) || c.options.length === 0) return "enum needs a non-empty options array";
            for (const o of c.options) {
                if (!isObject(o) || typeof o.value !== "string") return "every option needs a string value";
            }
            break;
        case "vector2":
            if (!isPositive(c.deadman_ms)) return "vector2 needs deadman_ms > 0";
            if (c.rate_ms !== undefined && !isPositive(c.rate_ms)) return "rate_ms must be > 0";
            break;
        case "sensor":
            if (!SENSOR_VALUE_TYPES.includes(c.value_type)) return "sensor needs value_type number|bool|string";
            break;
    }
    return null;
}

/** Narrows an untrusted `hello.device` to a descriptor, or explains why it isn't one. */
export function validateDescriptor(d: unknown): { ok: true; descriptor: DeviceDescriptor } | { ok: false; error: string } {
    const fail = (error: string) => ({ ok: false as const, error });
    if (!isObject(d)) return fail("device must be an object");
    if (typeof d.id !== "string" || !ID_RE.test(d.id)) return fail("device.id must match [a-z0-9][a-z0-9_-]{0,31}");
    if (typeof d.name !== "string" || !d.name.trim()) return fail("device.name is required");
    for (const field of ["model", "hardware", "fw"]) {
        const err = optionalString(d, field);
        if (err) return fail(`device.${err}`);
    }
    const caps = d.capabilities;
    if (!Array.isArray(caps) || caps.length < 1 || caps.length > MAX_CAPABILITIES) {
        return fail(`device.capabilities must hold 1..${MAX_CAPABILITIES} entries`);
    }
    const seen = new Set<string>();
    for (const [i, c] of caps.entries()) {
        const err = validateCapability(c);
        if (err) return fail(`capabilities[${i}]: ${err}`);
        const id = (c as { id: string }).id;
        if (seen.has(id)) return fail(`capabilities[${i}]: duplicate id "${id}"`);
        seen.add(id);
    }
    return { ok: true, descriptor: d as unknown as DeviceDescriptor };
}

/** Whether clients may send commands to this capability. */
export function isWritable(c: Capability): boolean {
    switch (c.type) {
        case "action":
        case "vector2":
            return true;
        case "toggle":
        case "range":
        case "enum":
        case "color":
            return c.writable !== false;
        default:
            return false;
    }
}

/** Whether this capability carries a value in `state`. */
export function hasState(c: Capability): boolean {
    return c.type !== "action" && c.type !== "video";
}

export function validateCommandValue(c: Capability, v: unknown): string | null {
    switch (c.type) {
        case "action":
            return v === undefined || v === null ? null : "action takes no value";
        case "toggle":
            return typeof v === "boolean" ? null : "value must be a boolean";
        case "range":
            if (!isNumber(v)) return "value must be a number";
            return v >= c.min && v <= c.max ? null : `value must be ${c.min}..${c.max}`;
        case "enum":
            return c.options.some((o) => o.value === v)
                ? null
                : `value must be one of ${c.options.map((o) => o.value).join(", ")}`;
        case "color":
            return typeof v === "string" && COLOR_RE.test(v) ? null : 'value must be a "#rrggbb" color';
        case "vector2":
            if (!isVector2(v)) return "value must be {x, y}";
            return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 ? null : "x and y must be -1..1";
        default:
            return "capability takes no commands";
    }
}
