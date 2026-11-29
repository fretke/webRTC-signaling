// Device token checks (docs/PROTOCOL.md §8).
//
//   HUB_DEVICE_TOKENS_FILE=/path/devices.json   {"robot": "secret1", "curtain-livingroom": "secret2"}
//   HUB_DEVICE_TOKEN=shared-secret              one token for every device (prototyping)
//
// With neither set, every device is accepted and a warning is logged.

import crypto from "crypto";
import fs from "fs";
import type { Authorizer, Logger } from "./Hub";

const digest = (s: string) => crypto.createHash("sha256").update(s).digest();
const tokensMatch = (expected: string, given: unknown) =>
    typeof given === "string" && crypto.timingSafeEqual(digest(expected), digest(given));

export function loadAuthorizer(env: NodeJS.ProcessEnv = process.env, logger: Logger = console): Authorizer {
    if (env.HUB_DEVICE_TOKENS_FILE) {
        const tokens = JSON.parse(fs.readFileSync(env.HUB_DEVICE_TOKENS_FILE, "utf8")) as Record<string, string>;
        logger.log(`[auth] per-device tokens for ${Object.keys(tokens).length} device(s)`);
        return (deviceId, token) => {
            const expected = Object.hasOwn(tokens, deviceId) ? tokens[deviceId] : undefined;
            return typeof expected === "string" && tokensMatch(expected, token);
        };
    }
    const shared = env.HUB_DEVICE_TOKEN;
    if (shared) {
        logger.log("[auth] shared device token");
        return (_deviceId, token) => tokensMatch(shared, token);
    }
    logger.warn("[auth] no HUB_DEVICE_TOKEN or HUB_DEVICE_TOKENS_FILE set: accepting every device");
    return () => true;
}
