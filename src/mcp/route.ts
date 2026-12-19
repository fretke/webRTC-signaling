// The /mcp endpoint: MCP over Streamable HTTP (stateless: a fresh server per request), guarded
// by a bearer token. Mounted by createHubServer only when a token is configured.

import crypto from "crypto";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Logger } from "../hub/Hub";
import type { HubLink } from "./HubLink";
import { registerTools } from "./tools";

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest();

/** Constant-time check of `Authorization: Bearer <token>`. */
function authorized(header: string | undefined, expected: Buffer): boolean {
    const m = /^Bearer\s+(.+)$/i.exec(header ?? "");
    return !!m && crypto.timingSafeEqual(sha256(m[1]!.trim()), expected);
}

const rpcError = (res: express.Response, status: number, message: string) =>
    res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });

export function mcpRouter(token: string, link: HubLink, logger: Logger, exclude: string[] = []): express.Router {
    const excluded = new Set(exclude.map((id) => id.trim()).filter(Boolean));
    const expected = sha256(token);
    const router = express.Router();

    router.use((req, res, next) => {
        if (authorized(req.headers.authorization, expected)) return next();
        logger.warn(`[mcp] refused request without a valid token from ${req.socket.remoteAddress}`);
        res.setHeader("WWW-Authenticate", "Bearer");
        rpcError(res, 401, "Unauthorized");
    });

    router.post("/", express.json({ limit: "64kb" }), async (req, res) => {
        const server = new McpServer({ name: "device-hub", version: "1.0.0" });
        registerTools(server, link, logger, excluded);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
            void transport.close();
            void server.close();
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (err) {
            logger.warn(`[mcp] request failed: ${String(err)}`);
            if (!res.headersSent) rpcError(res, 500, "Internal server error");
        }
    });

    // Stateless: no server-initiated stream (GET) and no sessions to end (DELETE).
    router.all("/", (_req, res) => {
        rpcError(res, 405, "Method not allowed");
    });

    return router;
}
