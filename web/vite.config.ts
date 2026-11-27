import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The signaling server (express + ws) runs on :3000. In dev, Vite serves the UI
// and forwards the WebSocket to it, so the page code always uses its own origin.
const SIGNALING = process.env.SIGNALING_URL ?? 'http://localhost:3000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from a phone on the LAN
    proxy: {
      '/ws': { target: SIGNALING, ws: true },
    },
  },
})
