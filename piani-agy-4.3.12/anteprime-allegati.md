# Piano agy 4.3.12 — Nuova lezione: miniature, selezione multipla, anteprima, pagine PDF

Ramo: `agy/4.3.12-anteprime-allegati` (base: `main` 71bc72df = 4.3.11 stable).
Regole: solo codice + test automatici (vitest/pytest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt
o Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo
scegli l'opzione scritta qui. Commit e push sul tuo ramo. Testi dell'interfaccia in italiano.

File principali: `frontend/src/components/lessons/NewLessonDialog.tsx` (sezione «Materiali», righe ~880-960),
`frontend/src/components/sources/SourceControls.tsx`, `frontend/src/lib/sourceDefaults.ts`, `frontend/src/api/archive.ts`,
`rt/api/routers/archive.py` + `rt/services/archive_service.py` (solo per l'anteprima Word, punto 4).
Estrai i pezzi nuovi in file propri sotto `frontend/src/components/sources/` (es. `SourcePreview.tsx`,
`PdfPages.tsx`, `selection.ts`) invece di gonfiare NewLessonDialog.

## 1. Miniature con anteprima reale

- Immagini (png/jpg/webp/gif/heic): `URL.createObjectURL(file)` in `<img class="object-cover">` che riempie il riquadro
  della miniatura (h-12 w-16), revocare l'URL allo smontaggio. Se l'immagine non si carica (HEIC su Windows) → `onError`
  torna all'icona attuale (`SourceFileIcon`).
- PDF: prima pagina disegnata con pdf.js (punto 3), in piccolo (scala per ~64 px di larghezza). Finché carica, o se fallisce,
  l'icona attuale.
- PPTX, DOCX, TXT, MD: icona attuale.
- I badge (`SourceBadges`) restano sopra la miniatura: dare loro uno sfondo semi-opaco (`bg-card/80 rounded px-0.5`)
  così si leggono sopra l'immagine. `KnownBadge` e nome sotto come oggi.

## 2. Selezione multipla e modifica in massa

Stato: sostituire `openMaterial: string | null` con `selected: string[]` (nomi file, in ordine della lista) + `anchor: string | null`
(ultimo cliccato senza Shift) + `focus: string | null` (ultimo cliccato: è il file mostrato nell'anteprima).
Logica pura in `selection.ts` con test vitest.

Clic sulla miniatura:
- clic semplice: seleziona solo quel file (anchor = focus = file). Clic semplice sull'unico file già selezionato: deseleziona
  tutto (chiude il pannello, come oggi).
- Shift+clic: seleziona l'intervallo da anchor al file cliccato (inclusi), sostituendo la selezione; focus = file cliccato,
  anchor invariato. Senza anchor si comporta come clic semplice.
- ⌘+clic (Mac) / Ctrl+clic (Windows) — usa `e.metaKey || e.ctrlKey`: aggiunge/toglie quel file; anchor = focus = file.
- ⌘A/Ctrl+A quando il focus è su una miniatura: seleziona tutti. Esc nel pannello: deseleziona (senza chiudere il modale;
  se nessuna selezione, Esc fa ciò che fa oggi).
- Miniature selezionate: bordo `border-2 border-link` (come oggi); il focus ha in più `ring-2 ring-link/40`.
- `aria-pressed` sulle miniature resta; aggiungere sopra la barra un testo piccolo «3 file selezionati» quando sono più di uno,
  con un link «Deseleziona».
- Rimozione o aggiunta di file: togliere dalla selezione i nomi che non esistono più.

Barra delle opzioni (la stessa riga di oggi, `data-testid="source-layer"`) applicata a TUTTA la selezione:
- Valore mostrato: se tutti i selezionati hanno lo stesso valore, quel pulsante attivo; se diverso, NESSUN pulsante attivo
  (stato «misto») e accanto all'etichetta d'uso «Misto» al posto di «Contesto»/«Guida». Clic su un pulsante = applica a tutti
  (una sola `setMaterialOptions` con tutti i patch).
- Funzione pura `selectionReasons(items, ctx)` in `sourceDefaults.ts` (con test) che unisce le `sourceReasons` dei singoli:
  - **Estrai** (Testo / Testo e immagini / Solo immagini): se nella selezione c'è almeno un Word/TXT/MD e almeno un file
    che non lo è, il GRUPPO intero è disabilitato con motivo «Word, TXT e MD hanno solo testo: selezionali a parte». Se sono
    tutti Word/TXT/MD resta com'è oggi (solo Testo). Un pulsante è disabilitato se è indisponibile per almeno un selezionato
    (motivo del primo).
  - **Uso**: Guida disabilitata con più di un file selezionato («La guida è una sola: seleziona un solo file»), oltre ai motivi
    di oggi (registrazione presente). Contesto/Integra: disabilitati se la guida (`primaryMaterialName`) è nella selezione
    («C’è la guida nella selezione: scegline un’altra prima»). Se TUTTI i selezionati sono «Solo immagini» → `off` come oggi;
    se solo alcuni lo sono, i pulsanti restano attivi e il cambio si applica solo ai file con testo (gli altri restano
    contesto, come già fa `optionsOf`).
  - **Affidabilità**: sempre disponibile per tutti.
  - **Pagine** (Tutte / Intervallo): mostrata SOLO se la selezione è un solo PDF o PPTX con più di una pagina (come oggi).
    Con più file o tipi misti la sezione non compare.
- **Elimina**: con più file l'etichetta diventa «Elimina 3 fonti» e li toglie tutti (una conferma non serve: è prima
  dell'invio, si possono riaggiungere).
- Il comportamento di `optionsOf`/`primaryMaterialName`/`updateMaterial` resta identico per il singolo file; aggiungere
  `updateMaterials(files, patch)` che applica lo stesso patch a più file.

## 3. Anteprima sotto le opzioni (dentro il bordo tratteggiato)

Nuovo blocco sotto la riga delle opzioni, dentro il riquadro tratteggiato dei materiali (stesso contenitore di
`source-layer`, `data-testid="source-preview"`), altezza massima ~320 px con scroll interno, mostra il file `focus`.
Con più file selezionati, in alto a sinistra una riga piccola «Anteprima: <nome>».
Pulsante piccolo per comprimere/espandere l'anteprima, stato ricordato con `usePreference('sources.preview', true)`.

- **Immagine**: `<img>` intera (object-contain, max-h 300 px), fallback «Anteprima non disponibile per questo formato» (HEIC su Windows).
- **TXT / MD**: `await file.text()` (decodifica utf-8; se ci sono caratteri � riprovare con `TextDecoder('windows-1252')`),
  mostra i primi 20.000 caratteri in `<pre class="whitespace-pre-wrap text-meta">`; MD come testo semplice (niente rendering).
- **DOCX**: testo dal server (punto 4) mostrato come TXT. Durante il caricamento uno skeleton.
- **PDF**: griglia di miniature delle pagine (pdf.js), 4-6 per riga a seconda della larghezza, numero di pagina sotto
  ciascuna. Disegno pigro (IntersectionObserver: si disegna solo ciò che è visibile, max ~2 pagine in parallelo),
  canvas → `toDataURL`/bitmap in cache per file+pagina (Map in memoria, scartata alla chiusura del modale).
- **PPTX**: la stessa griglia ma con riquadri numerati «Diapositiva N» senza immagine (pagine = `pagine_totali` dei facts);
  la selezione delle pagine funziona uguale. Se il file è già in archivio (`facts.entry`), usare le immagini dal server
  `/api/v1/archive/{sha}/pages/{n}.png` (vale anche per PDF già in archivio come alternativa a pdf.js: NON serve, usa
  pdf.js per tutti i PDF).

### pdf.js
- Dipendenza `pdfjs-dist` (versione 5.x stabile, fissata esatta in package.json). Import SOLO dinamico
  (`await import('pdfjs-dist')`) dentro un modulo `frontend/src/lib/pdf.ts`, così il JS iniziale non cresce
  (`npm run check:bundle` deve passare SENZA alzare il budget). Worker: `import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'`
  e `GlobalWorkerOptions.workerSrc = workerUrl` (file servito dall'app stessa: deve funzionare offline e nella finestra
  pywebview di Mac e Windows). Niente CDN.
- `getDocument({ data: await file.arrayBuffer() })`; un documento aperto per file, riusato da miniatura e griglia,
  `destroy()` quando il file esce dalla lista o il modale si chiude.
- Errori (PDF protetti, corrotti): griglia di riquadri numerati come per PPTX + scritta «Anteprima non disponibile».

### Scelta di inizio e fine pagina (solo PDF/PPTX, solo con UN file selezionato)
- Primo clic su una pagina: diventa **Inizio** (badge in alto a sinistra sulla pagina con icona e «Inizio», più un
  pulsantino × per toglierlo).
- Secondo clic su un'altra pagina: diventa **Fine** (badge «Fine» con ×). Se è prima dell'inizio, i due si scambiano.
  Clic sulla stessa pagina dell'inizio: inizio = fine (intervallo di una pagina, il badge mostra «Inizio · Fine»).
- Le pagine tra inizio e fine hanno sfondo/bordo `link` tenue; fuori dall'intervallo restano normali (non oscurate).
- Con inizio e fine già messi, un clic su un'altra pagina non fa nulla e mostra il suggerimento «Togli Inizio o Fine per
  cambiare l'intervallo» (title/tooltip della griglia).
- × su Inizio: toglie l'inizio (se c'è una fine, la fine resta come unico marcatore in attesa). × su Fine: toglie la fine.
- Collegamento con `PagesOptions`: appena ci sono inizio e fine, `pagine = "da-a"` (modalità Intervallo attiva, campi Da/A
  compilati). Con un solo marcatore l'opzione non cambia ancora. Togliendo i marcatori torna «Tutte le pagine» (`pagine = null`).
  Viceversa, se l'utente scrive in Da/A o sceglie Intervallo dai pulsanti, i marcatori della griglia seguono quei valori;
  «Tutte le pagine» toglie i marcatori. Unica fonte di verità: `options.pagine` del file + uno stato locale per il marcatore
  singolo in attesa.
- Il valore precompilato da `entry.da_continuare` (file già in archivio, «riprendi da») appare già come marcatori.
- Quando si mettono i marcatori scorrere la griglia non deve saltare; la pagina di inizio esistente va portata in vista
  all'apertura dell'anteprima.

## 4. Server: testo di anteprima per Word

- `InspectedFile` + campo `anteprima: str | None` (default None). In `inspect_upload`, per .docx/.txt/.md: testo delle
  prime pagine di `_document_pages` uniti con riga vuota, tagliato a 20.000 caratteri; per gli altri None.
- `fileFacts` (frontend/src/api/archive.ts): chiamare `inspect` anche per .docx (anche se il file è già in archivio, per
  avere `anteprima`); aggiungere `anteprima` a `FileFacts`. TXT/MD si leggono nel browser (punto 3), niente server.
- Rigenerare `docs/openapi.json` e `frontend/src/api/schema.d.ts` (`npm run gen:api`) se lo schema li contiene.
- Test pytest per `inspect_upload` con un docx piccolo creato nel test (python-docx) e RT_DATA_DIR finto.

## 5. Test automatici richiesti
- vitest `selection.test.ts`: clic, Shift+clic avanti/indietro, ⌘/Ctrl+clic, rimozione file.
- vitest `sourceDefaults.test.ts`: `selectionReasons` per: immagini sole; immagini + DOCX (Estrai disabilitato, Affidabilità
  ok, Pagine assente); più PDF (Pagine assente, Guida disabilitata); guida nella selezione; tutti solo immagini.
- vitest per la logica dei marcatori (funzione pura `pageMarks(pagine, pending)` + `clickPage`) incluso scambio e inizio = fine.
- Aggiornare `NewLessonDialog.test.tsx`: i test esistenti che aprono le opzioni con un clic devono continuare a passare;
  aggiungere: Shift+clic su 3 immagini → «Bassa» le mette tutte a bassa (badge); valori diversi → nessun pulsante attivo.
  pdf.js va mockato nei test jsdom (`vi.mock('@/lib/pdf')`).
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build && npm run check:bundle`, `pytest tests -k "archive or inspect"`.

## Fuori piano
- Niente rendering delle PPTX (servirebbe LibreOffice/Keynote: lento).
- Nessun cambiamento a come le opzioni vengono inviate al server (`sendLesson`): cambia solo come si scelgono.
