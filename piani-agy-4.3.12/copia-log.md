# Piano agy 4.3.12 — «Copia log» della lezione e «Copia registri» in Avanzate

Ramo: `agy/4.3.12-copia-log` (base: `claude/rt-4.3.12-beta` 7b36cea0).
Regole: solo codice + test automatici (pytest/vitest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt
o Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo
scegli l'opzione scritta qui. Commit e push sul tuo ramo. Testi dell'interfaccia in italiano.

Scopo: due pulsanti per il debug rapido. Il testo si costruisce nel backend (un endpoint per ciascuno), il frontend lo
copia negli appunti. Nessun segreto deve uscire: tutto passa da `mask_secrets()` (punto 1).

## 1. Modulo backend `rt/services/debug_bundle.py` (nuovo)

Funzioni pure, testabili senza app:

- `mask_secrets(text) -> str`: chiama `GLOBAL_CREDENTIALS.sanitize_secrets(text)` (rt/llm/credentials.py, già usato da
  `collect_diagnostic_text` in rt/window.py) dentro try/except, POI applica sempre questi regex aggiuntivi:
  - token bot Telegram `\b\d{6,12}:[A-Za-z0-9_-]{30,}\b` → `[REDACTED_TELEGRAM]`
  - parametri in URL/query/JSON `(?i)\b(api[_-]?key|key|token|access_token|secret|password|code)=([^&\s"']{6,})` →
    `\1=[REDACTED]`
  - campi JSON `(?i)"(api[_-]?key|authorization|token|secret|password)"\s*:\s*"[^"]{6,}"` → `"\1": "[REDACTED]"`
  - header `(?i)(x-api-key|x-goog-api-key|authorization)\s*:\s*\S+` → `\1: [REDACTED]`
  Attenzione: `code=` serve per il link di login (`/login?code=...`) che finisce in api.log.
- `rt_header() -> list[str]`: riga «RT <versione> · <sistema> <release> (<arch>)», «Cartella dati: ...»,
  «Generato: <data ora locale ISO>». Riusa la logica di `collect_diagnostic_text` (spostala qui e falla chiamare da
  window.py, così resta una sola copia).

### 1a. `lesson_debug_text(lesson_dir, lesson_id) -> tuple[str, dict]`
Ritorna il testo e `{"bytes": n, "troncato": bool}`. Sezioni nell'ordine, ognuna con intestazione `=== <titolo> ===`:
1. Intestazione RT (sopra) + lezione: id, titolo, data, materia, stato, cartella, tipo di storage (cartella o «db»),
   contenuto di `pipeline_version.json` se c'è. Prendi titolo/stato dagli stessi dati che usa il dettaglio lezione.
2. **Lavorazioni**: ultimi 30 Job del DB con `lesson_path == lesson_dir` (più recenti prima): id[:8], type, state,
   attempts/max_attempts, created/started/finished, `error` completo; per ognuno gli ultimi 10 JobEvent (data, tipo,
   messaggio/dati brevi). Se il DB non c'è: «(database non disponibile)».
3. **worker.log**: dal file `<data_dir>/logs/worker.log` le righe che contengono uno degli id[:8] dei job del punto 2
   (`▶ job X`, `■ job X`, `⚠️ job X`) o il nome della cartella della lezione; in più, per ogni `▶ job X` tieni anche le
   righe che seguono fino al `■ job X` se nel frattempo non inizia un altro `▶ job`. Leggi al massimo gli ultimi 20 MB
   del file (seek dalla fine) per non bloccarti su file enormi.
4. **Avvisi e tempi**: contenuto di `lesson_notices.json`, `prepare_timing.json`, `telemetry_summary.json` se esistono
   (via `lesson_path()` + `rt.storage.fs`, così funziona anche con le lezioni nel database).
5. **llm_debug.log**: tutto il file (via `lesson_path(lesson_dir, "llm_debug.log")` + `fs.open`). Se il file manca ma
   il DB ha le chiamate (`rt.db.llm_calls.load_entries`), scrivi quelle come JSON Lines.

Tetto `LESSON_LIMIT = 2 * 1024 * 1024` byte (UTF-8) sul testo finale. Se lo supera, riduci in quest'ordine finché
rientra: (a) nelle righe di llm_debug con `status == "success"` accorcia `content_text` e `reasoning_text` a 1500
caratteri + `… [accorciato, N caratteri]`, partendo dalle più vecchie; (b) togli le righe success più vecchie intere;
(c) tronca le sezioni 3 e 4 dalla testa. Le righe con errore non si toccano. Se hai ridotto, aggiungi in cima la riga
`(Testo ridotto per stare negli appunti: le risposte complete sono in llm_debug.log nella cartella della lezione.)`.
Maschera i segreti PRIMA di misurare.

### 1b. `logs_debug_text(hours=12) -> tuple[str, dict]`
File, in quest'ordine: `desktop.log`, `api.log`, `worker.log` nella cartella logs, poi qualunque altro `*.log` nella
stessa cartella (es. `browser-install.log`, `macparakeet-install.log`) e `install.log` degli aggiornamenti
(`rt/core/app_update.py` `_updates_dir()`), se esistono. Per ciascuno:
- leggi al massimo gli ultimi 20 MB (seek dalla fine, scarta la prima riga parziale);
- tieni le righe delle ultime `hours` ore: una riga che inizia con `YYYY-MM-DD HH:MM:SS` (anche con `,mmm`/`.mmm` o `T`)
  ha quella data (ora locale); le righe senza data ereditano quella della riga precedente; le righe prima della prima
  data sono considerate vecchie;
- se nelle ultime ore non c'è nessuna riga (o il file non ha date), prendi le ultime 200 righe;
- intestazione `=== <nome> (<righe tenute> di <totali lette>, ultime 12 ore | ultime 200 righe) ===`.
Tetto totale `LOGS_LIMIT = 1024 * 1024` byte dopo il mascheramento: se lo supera, togli righe dalla TESTA di ogni file
in proporzione alla sua dimensione (ogni file tiene almeno le sue ultime 50 righe) e segnalalo nell'intestazione con
«ridotto». In cima: intestazione RT del punto 1.

## 2. API

- `GET /api/v1/lessons/{lesson_id}/debug-log` in `rt/api/routers/lessons.py` (dipendenze `LessonDir`, `Actor` come gli
  altri endpoint della lezione). Risposta JSON `{testo: str, bytes: int, troncato: bool}` (schema Pydantic in
  rt/api/schemas.py). Funziona anche mentre la lezione è in lavorazione (solo lettura, nessun lock lungo).
- `GET /api/v1/system/logs/debug?hours=12` in `rt/api/routers/system.py`, stessa forma di risposta. `hours` 1..72,
  default 12. Solo per l'utente proprietario (stessa dipendenza `Actor` degli altri endpoint system; NON esporlo nelle
  route readonly).
- Rigenera `docs/openapi.json` (come fanno gli altri endpoint) e poi `npm run gen:api` in frontend/.

## 3. Frontend

Helper `frontend/src/lib/copyText.ts`: `copyFromRequest(load: () => Promise<string>)`. WebKit (app Mac) rifiuta
`writeText` se arriva dopo un `await` fuori dal gesto dell'utente, quindi:
- se esiste `window.ClipboardItem` e `navigator.clipboard.write`: `navigator.clipboard.write([new ClipboardItem({
  'text/plain': load().then((t) => new Blob([t], { type: 'text/plain' })) })])` chiamato SUBITO nel click;
- altrimenti `const t = await load(); await navigator.clipboard.writeText(t)`.
Test vitest con i due rami (mock).

### 3a. Dettagli lezione
`frontend/src/components/lesson/panels/DetailsPanel.tsx`, gruppo di pulsanti (riga ~545): nuovo pulsante IN FONDO,
dopo «Messaggi salvati», stesso stile (`variant="outline"`, icona lucide `ScrollText` o `FileText` 16px),
`data-testid="copy-lesson-log"`, testo «Copia log». Durante il caricamento icona spinner + «Copio…» e pulsante
disabilitato; poi per 2 s «Copiato» con `Check` e a destra, in `text-meta text-muted-foreground`, la dimensione
(«340 KB»; se troncato «2 MB · ridotto»). Errore → testo «Copia non riuscita» per 3 s e `title` con il messaggio.

### 3b. Impostazioni › Avanzate
`frontend/src/components/settings/advanced.tsx`: nuova riga subito sotto «Mostra registri» nel gruppo «Dati e backup»:
label «Copia registri», pulsante «Copia», descrizione «Copia negli appunti le ultime 12 ore dei registri (al massimo
1 MB), senza chiavi né token.». NON è un'azione desktop (pywebview): chiama l'endpoint, quindi va mostrata anche nel
browser. Esito nella stessa area avvisi della sezione (`setNotice`): «Registri copiati (640 KB).» oppure
«Registri copiati (1 MB, ridotti alle righe più recenti).»; errore con `setError`.
`data-testid="copy-logs"`.

## 4. Test

- pytest `tests/test_debug_bundle.py`:
  - mask_secrets: chiave sk-…, AIza…, Bearer, token Telegram, `?code=...`, `"api_key": "..."` spariscono; testo
    normale invariato.
  - logs_debug_text con file finti (RT_DATA_DIR temporaneo): filtro 12 ore con righe senza data che ereditano; file
    senza date → ultime 200; tetto 1 MB rispettato e ogni file con almeno 50 righe; file mancanti ignorati.
  - lesson_debug_text: lezione finta con llm_debug.log grande (> 2 MB) → ≤ 2 MB, le righe error intere, la nota di
    riduzione presente; job e righe worker.log della lezione inclusi, quelli di un'altra lezione no.
  - endpoint: 200 con `testo/bytes/troncato` (TestClient come gli altri test API).
- vitest: DetailsPanel mostra «Copia log» dopo «Messaggi salvati» e chiama l'endpoint; advanced.tsx mostra «Copia
  registri» anche senza pywebview; copyText.ts due rami.
- `collect_diagnostic_text` continua a funzionare (test esistenti verdi).
