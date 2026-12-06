import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base './' so the build works from any folder or host (and inside Capacitor later).
// /api goes to the listening server (server/transcribe-server.mjs) during development.
const proxy = { '/api': 'http://localhost:8787' }

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
})
