import { createHubServer } from "./hub/server";
import { loadAuthorizer } from "./hub/auth";

const { server, close } = createHubServer({
    authorize: loadAuthorizer(process.env),
    // Comma-separated extra origins for the client WebSocket; the hub's own origin is always allowed.
    allowedOrigins: (process.env.HUB_ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
    // Enables the /mcp endpoint for AI tools; unset means /mcp is off.
    mcpToken: process.env.HUB_MCP_TOKEN?.trim() || undefined,
    // Comma-separated device ids the AI tools must not see or control, e.g. "gate".
    mcpExclude: (process.env.HUB_MCP_EXCLUDE ?? "").split(",").map((s) => s.trim()).filter(Boolean),
});

const PORT = Number(process.env.PORT ?? 3000);
server.listen(PORT, () => {
    console.log(`Hub listening on http://localhost:${PORT} (devices: /ws/device, clients: /ws/client${process.env.HUB_MCP_TOKEN?.trim() ? ", AI tools: /mcp" : ""})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void close().then(() => process.exit(0));
    });
}
