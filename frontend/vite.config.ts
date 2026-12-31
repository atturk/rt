/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

import { excalidrawAlias, excalidrawForRt } from './scripts/excalidraw-rt.ts'

// In sviluppo 'npm run dev' inoltra /api e /login a 'rt api' (127.0.0.1:8765): stessa
// origine come in produzione, dove FastAPI serve la build.
const API = process.env.RT_API_URL ?? 'http://127.0.0.1:8765'

// scripts/dev.sh --demo: stati ?demo=… per vedere caricamenti, errori ed elenchi vuoti. Mai nella build.
const demoStates: Plugin = {
  name: 'rt-demo-states',
  apply: 'serve',
  transformIndexHtml: () => [{
    tag: 'script', injectTo: 'head-prepend',
    children: readFileSync(new URL('./scripts/demo-states.js', import.meta.url), 'utf-8'),
  }],
}

export default defineConfig({
  plugins: [react(), tailwindcss(), excalidrawForRt(), process.env.RT_DEMO ? demoStates : null],
  resolve: {
    alias: [{ find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }, ...excalidrawAlias],
  },
  optimizeDeps: { rolldownOptions: { plugins: [excalidrawForRt()] } },
  server: {
    fs: {
      allow: ['..'],
    },
    proxy: {
      '/api': { target: API, changeOrigin: false },
      '/login': {
        target: API,
        // Solo il link monouso va all'API; /login senza codice è la pagina della SPA.
        bypass: (req) => (req.url?.includes('code=') ? undefined : req.url),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    globals: true,
  },
})
