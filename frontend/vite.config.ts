/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

import { excalidrawAlias, excalidrawForRt } from './scripts/excalidraw-rt.ts'
import { tableEditor } from './scripts/table-editor.ts'

// In sviluppo 'npm run dev' inoltra /api e /login a 'rt api' (127.0.0.1:8765): stessa
// origine come in produzione, dove FastAPI serve la build.
const API = process.env.RT_API_URL ?? 'http://127.0.0.1:8765'

// scripts/dev.sh --demo: gli stati ?demo=… e la pagina /demo che elenca tutte le schermate. Mai nella build.
const demoFile = (name: string) => readFileSync(new URL(`./scripts/${name}`, import.meta.url), 'utf-8')
const demoStates: Plugin = {
  name: 'rt-demo-states',
  apply: 'serve',
  transformIndexHtml: () => [{
    tag: 'script', injectTo: 'head-prepend',
    children: demoFile('demo-states.js'),
  }],
  configureServer: (server) => {
    server.middlewares.use((req, res, next) => {
      if (!req.headers.accept?.includes('text/html')) return next()
      demoSession(req.headers.cookie)
        .then((cookies) => { if (cookies.length) res.setHeader('Set-Cookie', cookies) })
        .catch(() => {}) // API non ancora pronta: la pagina lo dice da sé
        .finally(() => next())
    })
    server.middlewares.use('/demo', (req, res, next) => {
      if (!/^\/?(\?|$)/.test(req.url ?? '')) return next()
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(demoFile('demo-index.html').replace('/* stati */', () => demoFile('demo-states.js')))
    })
  },
}

/** In demo si entra da soli, in ogni riquadro e anche dopo un riavvio: i dati sono finti e il server è solo di questo computer. */
async function demoSession(cookie: string | undefined): Promise<string[]> {
  const me = await fetch(`${API}/api/v1/auth/me`, { headers: cookie ? { cookie } : {} })
  if (me.status !== 401) return []
  const { token } = JSON.parse(readFileSync(new URL('./e2e/.state/server.json', import.meta.url), 'utf-8')) as { token: string }
  const link = await fetch(`${API}/api/v1/auth/login-link`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
  const { pathname, search } = new URL(((await link.json()) as { url: string }).url)
  return (await fetch(`${API}${pathname}${search}`, { redirect: 'manual' })).headers.getSetCookie()
}

export default defineConfig({
  plugins: [react(), tailwindcss(), excalidrawForRt(), tableEditor(), process.env.RT_DEMO ? demoStates : null],
  resolve: {
    alias: [{ find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }, ...excalidrawAlias],
  },
  optimizeDeps: { rolldownOptions: { plugins: [excalidrawForRt(), tableEditor()] } },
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
    // Senza, i test userebbero l'editor senza la correzione di scripts/table-editor.ts.
    server: { deps: { inline: [/@atomic-editor\/editor/] } },
  },
})
