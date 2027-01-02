// Solo in sviluppo con RT_DEMO=1 (scripts/dev.sh --demo): gli stati scelti con ?demo=… nell'indirizzo,
// anche più di uno (?demo=app,aggiornamento). L'elenco completo, con i link, è nella pagina /demo.
// Le letture ferme non aprono connessioni, così più riquadri dello stesso browser non si bloccano fra loro.
(() => {
  // [nome, cosa mostra, pagina da cui guardarlo, altri stati che servono]
  const STATES = {
    'Ogni pagina': [
      ['caricamento', 'dati ancora in arrivo', '/'],
      ['errore', 'dati non arrivati', '/'],
      ['vuoto', 'elenchi senza niente', '/'],
      ['pagina-rotta', 'la pagina si è fermata per un errore', '/'],
      ['spento', 'RT chiuso mentre la pagina è aperta', '/'],
    ],
    'Ingresso': [
      ['primo-avvio', 'RT appena installato: niente modelli, componenti e lezioni', '/'],
      ['accesso', 'accesso scaduto: si rientra con il token stampato da scripts/dev.sh', '/'],
    ],
    'Intelligenza artificiale': [
      ['ia-ferma', 'la risposta non arriva mai', '{piena}?panel=domande'],
      ['ia-errore', 'il servizio risponde con un errore', '{piena}?panel=domande'],
    ],
    'Domande': [
      ['domande-finite', 'massimo di oggi raggiunto, altre in scadenza', '/domande'],
      ['domande-nessuna', 'niente in scadenza', '/domande'],
      ['ripasso-spento', 'ripasso giornaliero disattivato', '/domande'],
    ],
    'Studio': [
      ['zen', 'modalità zen già aperta', '{studio}'],
      ['lavagna-flottante', 'lavagna accanto al paragrafo', '{studio}?unita=1.2'],
      ['lavagna-lontana', 'rimasta indietro scorrendo: il pulsante in alto la richiama', '{studio}?unita=1.2', 'lavagna-flottante'],
      ['stampa-modifica', '«Modifica» su una stampa', '{studiata}?unita=1.2'],
      ['stampa-disegni-eliminati', '«Modifica» quando i disegni non ci sono più', '{studiata}?unita=2.2', 'stampa-modifica'],
      ['timer-verde', 'timer appena partito', '{studio}'],
      ['timer-giallo', 'a poco più di metà', '{studio}'],
      ['timer-arancione', 'resta circa un terzo', '{studio}'],
      ['timer-rosso', 'sta per finire', '{studio}'],
      ['timer-scaduto', 'finisce dopo cinque secondi', '{studio}'],
      ['timer-barra-alta', 'barra più alta', '{studio}', 'timer-giallo'],
      ['timer-barra-sottile', 'barra bassa, numeri nel pulsante', '{studio}', 'timer-giallo'],
      ['timer-senza-barra', 'solo il pulsante', '{studio}', 'timer-giallo'],
      ['timer-senza-numeri', 'solo il colore', '{studio}', 'timer-giallo'],
      ['timer-icona-neutra', 'icona sempre dello stesso colore', '{studio}', 'timer-giallo'],
      ['timer-senza-icona', 'zen senza icona, solo la barra', '{studio}', 'zen,timer-giallo'],
    ],
    'App desktop': [
      ['app', 'finestra dell’app: backup, permessi, diagnostica, condivisione', '/impostazioni/avanzate'],
      ['permessi-negati', 'microfono e cartelle negati dal sistema', '/permessi'],
      ['app-errore', 'backup e altre azioni dell’app che non riescono', '/impostazioni/avanzate'],
    ],
    'Aggiornamenti e componenti': [
      ['aggiornamento', 'versione nuova da scaricare e installare', '/impostazioni/info-aggiornamenti'],
      ['aggiornamento-errore', 'download della versione nuova non riuscito', '/impostazioni/info-aggiornamenti'],
      ['componenti-mancanti', 'componenti ancora da scaricare', '/impostazioni/lavorazione#componenti'],
      ['chiavi-illeggibili', 'archivio delle chiavi che non si apre', '/impostazioni/modelli-connessioni'],
    ],
    'Altri dispositivi': [
      ['tablet', 'RT su un tablet, con una lezione aperta sul computer', '/'],
      ['tablet', 'sul computer hai cambiato lezione', '{lavagna}'],
    ],
    'Altro': [
      ['tailscale', 'indirizzo per i dispositivi lontani', '/impostazioni/accesso'],
      ['tailscale-da-attivare', 'Tailscale c’è ma non porta ancora a RT', '/impostazioni/accesso'],
      ['tailscale-pubblico', 'indirizzo aperto a tutta Internet', '/impostazioni/accesso'],
      ['supporto', 'invito a sostenere RT nella barra', '/'],
    ],
  }
  window.rtDemoStates = STATES
  const known = new Set(Object.values(STATES).flat().map(([name]) => name))
  const active = new Set((new URLSearchParams(location.search).get('demo') ?? '').split(',').filter((name) => known.has(name)))
  if (!active.size) return
  const on = (...names) => names.some((name) => active.has(name))

  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const failure = (status, code, message) => json({ error: { code, message } }, status)
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  const original = window.fetch.bind(window)
  const API = '/api/v1'
  // Servono a entrare e a disegnare la cornice dell'app: lì caricamento, errore e vuoto non si applicano.
  const frame = /^\/api\/v1\/(auth|health|preferences|settings|system|setup|logs|client|components)/
  const empty = (value) => Array.isArray(value) ? []
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, Array.isArray(v) ? [] : v]))
      : value
  /** Un download finto: percentuale in base al tempo passato da quando è partito. */
  const progress = (started, seconds) => Math.min(1, (Date.now() - started) / 1000 / seconds)

  // --- aggiornamento dell'app: disponibile, download, pronto, installazione, riavvio
  const NEXT = '9.9.9', SIZE = 205e6
  const update = { phase: on('aggiornamento-errore') ? 'error' : 'idle', started: 0 }
  // Dopo «Installa e riavvia» la pagina riparte già aggiornata; ricaricandola ancora si ricomincia.
  const installed = on('aggiornamento') && sessionStorage.getItem('rt-demo-installed')
  sessionStorage.removeItem('rt-demo-installed')
  function updateInfo(real) {
    if (installed) return { ...real, supported: true, current: NEXT, latest: NEXT, available: false, error: null }
    let done = 0
    if (update.phase === 'downloading') {
      done = progress(update.started, 12)
      if (done === 1) update.phase = on('aggiornamento-errore') ? 'error' : 'ready'
    }
    const ready = update.phase === 'ready'
    return {
      ...real, supported: true, available: true, latest: NEXT, asset_name: `RT-${NEXT}.dmg`, asset_size: SIZE, error: null, ready,
      progress: {
        phase: update.phase, downloaded: Math.round(SIZE * (ready ? 1 : done)), total: SIZE, target: NEXT,
        error: update.phase === 'error' ? 'Download interrotto: la connessione è caduta.' : null,
      },
    }
  }

  // --- componenti: tutti da scaricare finché non si preme «Scarica»
  const downloads = {}
  function component(real) {
    const started = downloads[real.id]
    const done = started ? progress(started, 15) : 0
    const state = !started ? 'not_downloaded' : done === 1 ? 'ready' : 'downloading'
    return {
      ...real, state, error: null, error_detail: null, system_browser: null, system_app: null,
      in_use: state === 'ready' && real.in_use !== undefined ? 'component' : null,
      downloaded_bytes: Math.round(real.approx_bytes * done), total_bytes: started ? real.approx_bytes : null,
      percent: started ? Math.round(done * 100) : null, eta_seconds: null,
      eta_label: state === 'downloading' ? `circa ${Math.ceil(15 * (1 - done))} s` : null,
      download_bytes: null, disk_bytes: state === 'ready' ? real.approx_bytes * 2 : null,
    }
  }

  // --- primo avvio: le connessioni della demo non ci sono; quelle aggiunte da qui sì
  const seeded = new Set(['Servizio di prova', 'Server locale'])
  let setupOpen = true
  function firstRun(settings) {
    const connections = settings.connections.filter((item) => !seeded.has(item.name))
    return {
      ...settings, connections, setup_required: setupOpen && !connections.length, credentials: [], pricing: {}, auto_pricing: {}, stati_studio: [],
      notices: { ...settings.notices, dismissed: settings.notices.dismissed.filter((id) => id !== 'setup_wizard' || !setupOpen) },
      phases: settings.phases.map((phase) => seeded.has(phase.connection) ? { ...phase, connection: null, model: null } : phase),
      telegram: { ...settings.telegram, enabled: false, bot_token_set: false, bot_token_preview: null, chat_id_set: false, chat_id_preview: null },
    }
  }

  const tailnet = on('tailscale', 'tailscale-da-attivare', 'tailscale-pubblico')
    && { origin: 'https://computer-di-prova.rete-finta.ts.net', serve: !on('tailscale-da-attivare'), funnel: on('tailscale-pubblico'), local_port: 8766 }

  // --- Studio: zen già aperta e timer già avviato (rt-study-timer è il conto di questa finestra, vedi useStudyTimer.ts)
  if (on('zen')) {
    const timer = setInterval(() => {
      if (!document.querySelector('[data-testid="study-text"]')) return
      clearInterval(timer)
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true }))
    }, 200)
  }
  // --- Studio: lavagna flottante già aperta, rimasta indietro o su una stampa
  if (on('lavagna-flottante', 'stampa-modifica')) {
    localStorage.setItem('rt-device:studio-riquadro', 'board')
    const timer = setInterval(() => {
      const edit = document.querySelector('[data-testid="stamp-edit"]')
      if (!document.querySelector('[data-testid="study-text"]') || (on('stampa-modifica') && !edit)) return
      clearInterval(timer)
      if (edit && on('stampa-modifica')) { edit.click(); return }
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', shiftKey: true, bubbles: true }))
      if (on('lavagna-lontana')) setTimeout(() => {
        document.querySelector('[data-testid="study"]').style.minHeight = '260vh' // l'unità della demo è corta
        window.scrollTo({ top: 1200 })
      }, 2500)
    }, 300)
  }
  const lesson = Number(/^\/studio\/lezione\/(\d+)/.exec(location.pathname)?.[1])
  const left = Object.entries({ verde: 1, giallo: .6, arancione: .3, rosso: .07, scaduto: 5 / 3600 }).find(([name]) => on(`timer-${name}`))?.[1]
  const preferences = {}
  if (lesson && left) {
    const totalMs = 3600e3, remainingMs = totalMs * left
    sessionStorage.setItem('rt-study-timer', JSON.stringify({ lessonId: lesson, unitId: '1.1', totalMs, remainingMs, endsAt: Date.now() + remainingMs }))
    preferences['study.timer'] = { keep: true }
  }
  if (left || on('zen', 'lavagna-flottante', 'stampa-modifica')) preferences['study.parti-da-previsioni'] = false // si apre sul testo, non sulla bussola
  if (on('lavagna-flottante')) preferences['study.lavagna-flottante'] = true
  const view = Object.entries({
    'barra-alta': [125, true, 'bar'], 'barra-sottile': [40, true, 'button'], 'senza-barra': [0, true, 'button'], 'senza-numeri': [100, false, 'bar'],
    'icona-neutra': [100, true, 'bar', { tint: false }], 'senza-icona': [100, true, 'bar', { icon: false }],
  }).find(([name]) => on(`timer-${name}`))?.[1]
  if (on('ripasso-spento')) preferences['recall.daily'] = false
  if (view) preferences['study.timer-studio'] = preferences['study.timer-zen'] = { height: view[0], digits: view[1], place: view[2], ...view[3] }

  /** Le risposte che uno stato riscrive: [stati, metodo, percorso, risposta]. */
  const change = (body) => async (request) => {
    const response = await original(request)
    return response.ok ? json(body(await response.json()), response.status) : response
  }
  let loggedOut = on('accesso')
  let quit = on('spento')
  // Questi stati si vedono solo senza un ripasso già aperto: quello della demo resta com'è, qui se ne tiene uno a parte.
  const openReview = { rev: 0, review: null }
  const routes = [
    [on('domande-finite', 'domande-nessuna', 'ripasso-spento'), 'GET', /^\/recall\/review$/, change((body) => ({ ...body, ...openReview }))],
    [on('domande-finite', 'domande-nessuna', 'ripasso-spento'), 'PUT', /^\/recall\/review$/, async (request) => {
      const { base, review } = await request.json()
      Object.assign(openReview, { rev: base + 1, review })
      return json({ ...openReview, accepted: true })
    }],
    [Object.keys(preferences).length, 'GET', /^\/preferences$/, change((saved) => ({ ...saved, ...preferences }))],
    // Una preferenza cambiata da qui vale come sempre.
    [Object.keys(preferences).length, 'PUT', /^\/preferences\//, async (request, path) => {
      delete preferences[decodeURIComponent(path.split('/')[2])]
      return original(request)
    }],
    [on('domande-finite'), 'GET', /^\/recall\/daily\/questions$/, change((body) => ({ ...body, done_today: Math.max(20, body.done_today) }))],
    [on('domande-nessuna', 'ripasso-spento'), 'GET', /^\/recall\/daily\/questions$/, change((body) => ({
      ...body, enabled: !on('ripasso-spento'), items: body.items.map((item) => ({ ...item, due: false, due_on: null })),
    }))],
    [on('primo-avvio'), 'GET', /^\/settings$/, change(firstRun)],
    [on('primo-avvio'), 'POST', /^\/settings\/notices/, async (request) => { setupOpen = false; return original(request) }],
    [on('primo-avvio', 'componenti-mancanti'), 'GET', /^\/components$/, change((items) => items.map(component))],
    [on('primo-avvio', 'componenti-mancanti'), 'POST', /^\/components\/[^/]+\/(download|cancel)$/, async (request, path) => {
      const [, , id, action] = path.split('/')
      if (action === 'download') downloads[id] = Date.now()
      else delete downloads[id]
      const items = await (await original(new Request(`${API}/components`))).json()
      return json(component(items.find((item) => item.id === id)), 202)
    }],
    [on('aggiornamento', 'aggiornamento-errore'), 'GET', /^\/system\/update$/, change(updateInfo)],
    [on('aggiornamento', 'aggiornamento-errore'), 'PUT', /^\/system\/update\/channel$/, change(updateInfo)],
    [on('aggiornamento', 'aggiornamento-errore'), 'POST', /^\/system\/update(\/install)?$/, async (_request, path) => {
      const install = path.endsWith('install')
      Object.assign(update, { phase: install ? 'installing' : 'downloading', started: Date.now() })
      const real = await (await original(new Request(`${API}/system/update`))).json()
      return json(updateInfo(real), 202)
    }],
    // RT che riparte: dopo qualche secondo risponde la versione nuova e la pagina si ricarica.
    [on('aggiornamento'), 'GET', /^\/health$/, change((health) => {
      if (update.phase !== 'installing' || Date.now() - update.started < 6000) return health
      sessionStorage.setItem('rt-demo-installed', '1')
      return { ...health, version: NEXT }
    })],
    [installed, 'GET', /^\/system\/info$/, change((info) => ({ ...info, version: NEXT }))],
    [on('chiavi-illeggibili'), 'GET', /^\/settings$/, change((settings) => ({ ...settings, secrets_encrypted: true, secrets_unreadable: true }))],
    [tailnet, 'GET', /^\/system\/tailnet$/, async () => json(tailnet)],
    [on('tablet'), 'GET', /^\/computer\/lesson$/, async () => {
      const lessons = await (await original(`${API}/lessons`)).json()
      const open = lessons.find((item) => !item.is_sample) ?? lessons[0]
      return json({ here: false, lesson: open ? { id: open.id, title: open.titolo || open.argomenti } : null })
    }],
    [on('supporto'), 'GET', /^\/system\/support-prompt$/, change((body) => ({ ...body, visible: true }))],
    [on('pagina-rotta'), 'GET', /^\/(lessons|settings|calendar|archive)/, async () => json([null])],
    [true, 'POST', /^\/system\/quit$/, async () => { setTimeout(() => { quit = true }, 500); return new Response(null, { status: 204 }) }],
  ].filter(([enabled]) => enabled)

  window.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return original(request)
    if (quit) throw new TypeError('Failed to fetch')
    const path = url.pathname.slice(API.length), method = request.method
    if (loggedOut) {
      if (path !== '/auth/session' || method !== 'POST') return path === '/health' ? original(request) : failure(401, 'unauthorized', 'Accesso richiesto.')
      const response = await original(request)
      loggedOut = !response.ok
      return response
    }
    const route = routes.find(([, wanted, match]) => wanted === method && match.test(path))
    if (route) return route[3](request, path)
    if (method !== 'GET') {
      if (on('ia-ferma')) request.headers.set('X-RT-Demo', 'ia-ferma')
      if (on('ia-errore')) request.headers.set('X-RT-Demo', 'ia-errore')
      return original(request)
    }
    if (frame.test(url.pathname)) return original(request)
    if (on('caricamento')) {
      return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
    }
    if (on('errore')) return failure(500, 'demo', 'Errore finto della demo.')
    const response = await original(request)
    if (!on('vuoto', 'primo-avvio') || !response.ok || !response.headers.get('content-type')?.includes('json')) return response
    return json(empty(await response.json()), response.status)
  }

  // --- la finestra dell'app: le stesse funzioni che rt/window.py offre alla pagina, senza toccare il computer
  if (!on('app', 'permessi-negati', 'app-errore')) return
  const windows = /Win/i.test(navigator.platform)
  const permission = on('permessi-negati') ? 'denied' : 'authorized'
  let mic = on('permessi-negati') ? 'denied' : 'undetermined'
  const broken = on('app-errore')
  const folder = windows ? 'C:\\Lezioni' : '/Cartella di prova'
  const file = (name) => folder + (windows ? '\\' : '/') + name
  const SUMMARY = ['4 lezioni', '12 file', '38 domande']

  async function transfer(tipo, phases, result) {
    const tell = (event) => window.__rtBackup?.({ ...event, tipo })
    tell({ inizio: true })
    await wait(700)
    for (const [fase, totale] of phases) {
      for (let step = 1; step <= 8; step += 1) {
        tell({ fase, fatto: Math.round((totale * step) / 8), totale })
        await wait(250)
        if (broken && step === 5) return tell({ errore: 'Spazio insufficiente sul disco: libera almeno 2 GB e riprova.' })
      }
    }
    tell({ fine: true, ...result })
  }
  const start = (promise) => { void promise; return { ok: true } }
  const failed = { ok: false, messaggio: 'Operazione non riuscita: il file è usato da un’altra app.' }
  const actions = {
    apri_cartella_dati: () => broken ? failed : { ok: true },
    mostra_registri: () => broken ? failed : { ok: true },
    backup: () => start(transfer('backup', [['database', 1], ['media', 24], ['config', 1]], {
      percorso: file('backup'), riepilogo: SUMMARY, avviso_chiave: 'Salva questa chiave fuori dal computer: serve a ritrovare le chiavi API se ripristini il backup altrove.',
    })),
    esporta_tutto: () => start(transfer('esporta', [['copia', 480e6]], { percorso: file('rt.rtdb'), riepilogo: SUMMARY })),
    importa: () => ({ conferma: {
      titolo: 'Importare questa collezione?', azione: 'importa', percorso: file('rt.rtdb'),
      messaggio: 'Le lezioni e le impostazioni di adesso verranno sostituite da quelle del file.',
    } }),
    ripristina_pre_aggiornamento: () => start(transfer('importa', [['copia', 480e6]], { percorso: file('prima-aggiornamento.rtdb'), riepilogo: SUMMARY })),
    diagnostica: () => ({ diagnostica: {
      status: broken ? 'fail' : 'warn', riassunto: broken ? 'Un controllo non è riuscito.' : 'Tutto a posto, con un avviso.', percorso: file('diagnostica.txt'),
      controlli: [
        { name: 'Cartella dati', status: 'ok', message: 'Si legge e si scrive.' },
        { name: 'Spazio su disco', status: 'warn', message: 'Restano 4 GB.', fix: 'Libera spazio prima della prossima lezione.' },
        ...(broken ? [{ name: 'Modelli', status: 'fail', message: 'Il servizio non risponde.', fix: 'Controlla la connessione.' }] : []),
      ],
    } }),
    controlla_permessi: () => { window.rtNavigate?.('/permessi'); return { ok: true } },
    copia_token: () => broken ? failed : { copiato: true },
    scollega_dispositivi: () => ({ messaggio: 'Nessun altro dispositivo collegato.' }),
    apri_nel_browser: () => { window.open(location.href); return { ok: true } },
    esci: () => { quit = true; return { ok: true } },
  }
  const later = (fn) => async (...args) => { await wait(300); return fn(...args) }
  const shared = later(() => broken ? { errore: 'Condivisione non riuscita.' } : { ok: true })
  window.pywebview = { api: {
    azioni_avanzate: later(() => Object.keys(actions)),
    azione_avanzata: later((name) => actions[name]?.() ?? failed),
    conferma_azione: later(() => start(transfer('importa', [['copia', 480e6]], { percorso: file('rt.rtdb'), riepilogo: SUMMARY, chiave_mancante: true }))),
    chiave_backup: later((copia) => broken ? { errore: 'Chiave non disponibile.' } : copia ? { ok: true } : { chiave: 'ZGVtby1ydC1jaGlhdmUtZmludGEtbm9uLXVzYXJsYSE=' }),
    usa_chiave_backup: later((chiave) => chiave.length < 20 ? { errore: 'Questa chiave non apre il backup. Controlla di averla copiata tutta.' } : { ok: true }),
    salva_copia_backup: later(() => start(transfer('copia', [['copia', 480e6]], { percorso: file('backup.rtdb') }))),
    importa_collezione: later(() => start(transfer('importa', [['copia', 480e6]], { percorso: file('rt.rtdb'), riepilogo: SUMMARY }))),
    mostra_esportazione: async () => {},
    riavvia_dopo_importazione: async () => location.reload(),
    apri_aggiornamento: async () => {},
    apri_lavagna: async (id) => { window.open(`/lavagna/${id}`, `rt-lavagna-${id}`); return { ok: true } },
    segui_lavagna: async () => {},
    apri_guida: async (path = '') => { window.open(`/guida/${path}`.replace(/\/([?#]|$)/, '$1')); return { ok: true } },
    badge: async () => {},
    notifica: async () => {},
    file_in_attesa: async () => [],
    set_zoom: async (factor) => { document.documentElement.style.zoom = factor === 1 ? '' : String(factor) },
    stato_permessi: later(() => ({
      platform: windows ? 'win32' : 'darwin', microfono: mic,
      file_e_cartelle: { rilevante: true, percorso: folder, stato: permission },
      automazione_keynote: { rilevante: true }, elementi_background: { stato: permission }, rete_locale: { attivo: true },
    })),
    stato_microfono: async () => mic,
    richiedi_microfono: later(() => ({ status: (mic = 'authorized') })),
    apri_impostazioni_sistema: later(() => ({ ok: true })),
    condividi: shared,
    condividi_esportazione: shared,
    salva_esportazione: later(() => broken ? { errore: 'Il file non si può scrivere qui.' } : { ok: true }),
    pulisci_condivisione: () => {},
  } }
  window.addEventListener('load', () => window.dispatchEvent(new Event('pywebviewready')))
})()
