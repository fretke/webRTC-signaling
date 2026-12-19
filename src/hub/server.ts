import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer, type WebSocket } from "ws";
import type { AddressInfo } from "net";
import { Hub, type HubOptions } from "./Hub";
import { HubLink } from "../mcp/HubLink";
import { mcpRouter } from "../mcp/route";

const MAX_FRAME = 16 * 1024; // docs/PROTOCOL.md §2

// Compiled to dist/src/hub/server.js, so the repo root is three levels up.
const REPO_ROOT = path.resolve(__dirname, "../../..");

export interface HubServerOptions extends HubOptions {
    /**
     * Extra browser origins allowed on /ws/client, e.g. "https://hub.example.ts.net".
     * The page's own origin (Host or X-Forwarded-Host) is always allowed.
     */
    allowedOrigins?: string[];
    /** Bearer token for the /mcp endpoint (AI tools). Without it, /mcp is off (404). */
    mcpToken?: string;
    /** Device ids hidden from the /mcp tools (AI can neither see nor control them). */
    mcpExclude?: string[];
}

export interface HubServer {
    app: express.Express;
    server: http.Server;
    hub: Hub;
    close(): Promise<void>;
}

/**
 * Builds the HTTP server: the viewer UI, a small JSON API, the /mcp endpoint for AI tools (only
 * with a token), and two WebSocket endpoints:
 *   /ws/device  hub protocol for devices
 *   /ws/client  hub protocol for clients
 * WebSocket upgrades on any other path get a 404, and /ws/client upgrades from another site's
 * page get a 403 (see originAllowed).
 * Call listen() on the returned server.
 */
export function createHubServer(opts: HubServerOptions = {}): HubServer {
    const hub = new Hub(opts);
    const allowedOrigins = new Set((opts.allowedOrigins ?? []).map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean));
    const app = express();

    app.get("/api/devices", (_req, res) => {
        res.json(hub.devicesSnapshot());
    });

    // AI tools over MCP. The endpoint talks to the hub as an ordinary client over loopback.
    let mcpLink: HubLink | null = null;
    if (opts.mcpToken) {
        mcpLink = new HubLink(() => `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/client`);
        app.use("/mcp", mcpRouter(opts.mcpToken, mcpLink, opts.logger ?? console, opts.mcpExclude));
    }

    // Serve the viewer UI: the Vite build of ./web (run `npm run build` first).
    app.use(express.static(path.join(REPO_ROOT, "web", "dist"), {
        // Hashed asset files never change; index.html must always be revalidated.
        setHeaders: (res, file) => {
            if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            else res.setHeader("Cache-Control", "no-cache");
        },
    }));

    const server = http.createServer(app);
    const deviceWss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
    const clientWss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });

    deviceWss.on("connection", (ws: WebSocket) => hub.attachDevice(ws));
    clientWss.on("connection", (ws: WebSocket) => hub.attachClient(ws));

    server.on("upgrade", (req, socket, head) => {
        let pathname: string;
        try {
            pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        } catch {
            socket.destroy();
            return;
        }
        const wss = pathname === "/ws/device" ? deviceWss : pathname === "/ws/client" ? clientWss : null;
        if (!wss) {
            socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            return;
        }
        if (wss === clientWss && !originAllowed(req, allowedOrigins)) {
            (opts.logger ?? console).warn(`[hub] refused client from origin ${req.headers.origin}`);
            socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    });

    const close = () => new Promise<void>((resolve) => {
        mcpLink?.close();
        hub.close();
        for (const wss of [deviceWss, clientWss]) {
            for (const ws of wss.clients) ws.terminate();
        }
        server.close(() => resolve());
        server.closeAllConnections();
    });

    return { app, server, hub, close };
}

/**
 * Stops other websites from opening /ws/client through the viewer's browser (cross-site
 * WebSocket hijacking): browsers always send Origin on a WebSocket upgrade, and it must name
 * this hub, as the request's Host or, behind a reverse proxy such as `tailscale serve`, its
 * X-Forwarded-Host, or be listed in `allowed`. A page can set neither header itself.
 * Requests without Origin (devices, tools, tests) are not from a browser and pass.
 */
function originAllowed(req: http.IncomingMessage, allowed: Set<string>): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    let url: URL;
    try {
        url = new URL(origin);
    } catch {
        return false;
    }
    if (allowed.has(url.origin)) return true;
    const defaultPort = url.protocol === "https:" ? ":443" : url.protocol === "http:" ? ":80" : "";
    const normalize = (host: string) => {
        const h = host.trim().toLowerCase();
        return defaultPort && h.endsWith(defaultPort) ? h.slice(0, -defaultPort.length) : h;
    };
    const forwarded = req.headers["x-forwarded-host"];
    const hosts = [req.headers.host, ...(Array.isArray(forwarded) ? forwarded : [forwarded])]
        .flatMap((h) => (h ? h.split(",") : []))
        .map(normalize);
    return hosts.includes(url.host.toLowerCase());
}
