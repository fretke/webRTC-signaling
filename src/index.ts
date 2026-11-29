import { createHubServer } from "./hub/server";
import { loadAuthorizer } from "./hub/auth";

const { server, close } = createHubServer({ authorize: loadAuthorizer(process.env) });

const PORT = Number(process.env.PORT ?? 3000);
server.listen(PORT, () => {
    console.log(`Hub listening on http://localhost:${PORT} (devices: /ws/device, clients: /ws/client)`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void close().then(() => process.exit(0));
    });
}
