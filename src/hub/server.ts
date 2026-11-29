import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer, type WebSocket } from "ws";
import { Hub, type HubOptions } from "./Hub";

const MAX_FRAME = 16 * 1024; // docs/PROTOCOL.md §2

// Compiled to dist/src/hub/server.js, so the repo root is three levels up.
const REPO_ROOT = path.resolve(__dirname, "../../..");

export interface HubServer {
    app: express.Express;
    server: http.Server;
    hub: Hub;
    close(): Promise<void>;
}

/**
 * Builds the HTTP server: the viewer UI, a small JSON API, and two WebSocket endpoints:
 *   /ws/device  hub protocol for devices
 *   /ws/client  hub protocol for clients
 * WebSocket upgrades on any other path get a 404.
 * Call listen() on the returned server.
 */
export function createHubServer(opts: HubOptions = {}): HubServer {
    const hub = new Hub(opts);
    const app = express();

    app.get("/api/devices", (_req, res) => {
        res.json(hub.devicesSnapshot());
    });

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
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    });

    const close = () => new Promise<void>((resolve) => {
        hub.close();
        for (const wss of [deviceWss, clientWss]) {
            for (const ws of wss.clients) ws.terminate();
        }
        server.close(() => resolve());
        server.closeAllConnections();
    });

    return { app, server, hub, close };
}
