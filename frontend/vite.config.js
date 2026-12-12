import process from 'node:process'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// In development (and `vite preview`) the browser talks only to this server; anything under /api is
// forwarded to the backend. One origin means the sign-in cookie just works, with no CORS to configure.
// Override the target with API_PROXY_TARGET if the backend is not on port 4000.
const apiProxy = {
  '/api': {
    target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:4000',
    changeOrigin: true,
    configure: (proxy) => {
      // Prints the real reason for a 502 (ECONNREFUSED, ECONNRESET, ...) in the Vite terminal.
      proxy.on('error', (error, req) => {
        console.error(`[proxy error] ${req.method} ${req.url} -> ${error.code ?? ''} ${error.message}`)
      })
    },
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
})