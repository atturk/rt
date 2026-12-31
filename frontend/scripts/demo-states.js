// Solo in sviluppo con RT_DEMO=1 (scripts/dev.sh --demo): lo stato scelto con ?demo=… nell'indirizzo.
// Le letture ferme non aprono connessioni, così più riquadri dello stesso browser non si bloccano fra loro.
(() => {
  const state = new URLSearchParams(location.search).get('demo')
  if (!['caricamento', 'errore', 'vuoto', 'ia-ferma', 'ia-errore'].includes(state)) return
  // Servono a entrare e a disegnare la cornice dell'app: lì gli stati non si applicano.
  const frame = /^\/api\/v1\/(auth|health|preferences|settings|system|setup|logs|client)/
  const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const empty = (value) => Array.isArray(value) ? []
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, Array.isArray(v) ? [] : v]))
      : value
  const original = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (!path.startsWith('/api/') || frame.test(path)) return original(request)
    if (request.method !== 'GET') {
      if (state.startsWith('ia-')) request.headers.set('X-RT-Demo', state)
      return original(request)
    }
    if (state === 'caricamento') {
      return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
    }
    if (state === 'errore') return json({ error: { code: 'demo', message: 'Errore finto della demo.' } }, 500)
    const response = await original(request)
    if (state !== 'vuoto' || !response.ok || !response.headers.get('content-type')?.includes('json')) return response
    return json(empty(await response.json()), response.status)
  }
})()
