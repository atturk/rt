# Piano agy 4.3.12: Archivio riordinato e modernizzato

Ramo: `agy/4.3.12-archivio` (base: `main` 71bc72df = 4.3.11 stable). Destinazione: `claude/rt-4.3.12-beta`.
Wireframe approvato da Attilio: https://claude.ai/artifact/1JZK1oDAAwjHaXDmK17VFf (Claude lo confronta in review).
Regole: solo codice + test automatici (vitest/pytest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt
o Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo
scegli l'opzione scritta qui. Commit e push sul tuo ramo. Testi dell'interfaccia in italiano.

Lavoro parallelo da NON toccare: `agy/4.3.12-anteprime-allegati` (NewLessonDialog, SourceControls, /archive/inspect)
e PR #213 (rt/api/routers/images.py, MediaGallery.tsx). Qui si toccano solo l'Archivio e la sua API.

File principali: `frontend/src/components/archive/ArchivePage.tsx` (oggi 715 righe: dividilo in
`ArchiveList.tsx`, `ArchiveDetail.tsx`, `PageGrid.tsx`, `AddPanel.tsx`, `grouping.ts` nella stessa cartella),
`frontend/src/api/archive.ts`, `rt/services/archive_service.py`, `rt/api/routers/archive.py`, `rt/core/archive.py`.

## 1. Miniature nella forma giusta (causa del riquadro con bande vuote)

Oggi `PageGrid` usa `aspect-[3/4] object-contain` (ArchivePage.tsx:498): ogni pagina, anche una slide 16:9 o una foto,
sta in un riquadro verticale. E la griglia scarica le pagine a piena risoluzione (`/pages/{n}.png`, no-cache).

Server:
- Nuova rotta `GET /api/v1/archive/{sha}/pages/{n}/thumb.webp?v=…` → miniatura WEBP larga 320 px (altezza in
  proporzione, qualità 75) generata da `page_bytes` con Pillow e messa in cache su disco in
  `entry_dir(sha)/miniature/page-{n}.webp`. La cache si invalida se l'immagine della pagina è più recente
  (confronta mtime) e si cancella per la pagina in `crop` e `delete_pages`. Header `Cache-Control: private, max-age=31536000, immutable`
  (il `v` nella URL cambia quando cambia il file, vedi sotto). Dimensioni della miniatura nella risposta
  `X-Width`/`X-Height` non servono: il frontend usa naturalWidth/naturalHeight.
- `row()` aggiunge `versione: int` = mtime (secondi) di `pages.json` o, se manca, di `meta.json`. Il frontend lo usa come `v`.
- Test pytest: miniatura creata, ridotta a 320 px, rigenerata dopo un crop, 404 per pagina eliminata.

Frontend:
- `thumbUrl(sha, n, versione)` in `api/archive.ts`. `PageGrid` usa le miniature; la vista «Una alla volta» e il
  ritaglio continuano a usare l'immagine piena.
- Forma del riquadro: quella della PRIMA pagina del file, letta da `onLoad` (naturalWidth/naturalHeight) della sua
  miniatura e applicata a tutti i riquadri del file come `style={{ aspectRatio: w / h }}` (limitata tra 9/16 e 21/9).
  Finché non è nota: 4/3. Dentro il riquadro `object-contain` (le pagine fuori formato restano intere).
- Colonne della griglia: `minmax(150px,1fr)` per pagine orizzontali, `minmax(110px,1fr)` per verticali.

## 2. Più dati nella lista (server)

`row()` (quindi lista e dettaglio) aggiunge:
- `aggiunto_il: str` (ISO, già in meta.json).
- `lezioni: [{id, titolo, data, materia, pagine}]` (dagli `usages`, già calcolati; `usi` resta per compatibilità).
- `versione` (punto 1).
Aggiornare i modelli pydantic, `docs/openapi.json` e `frontend/src/api/schema.d.ts` (`npm run gen:api`).
Test pytest su `list_entries` con due lezioni finte.

## 3. Lista raggruppata per lezione

Logica pura in `grouping.ts` (con test vitest), input = righe della lista:
- Modalità `lezione` (predefinita), `tipo`, `nessuno`; scelta con un `<select>` «Raggruppa: lezione / tipo / nessuno»
  ricordata con `usePreference('archive.group', 'lezione')`.
- `lezione`: un gruppo per lezione, ordinati per data della lezione decrescente. Un file usato da più lezioni va SOLO
  nel gruppo della più recente, con a destra «anche in N altre» (N = lezioni − 1). In fondo il gruppo
  «Non ancora in una lezione» (file con `lezioni` vuoto), ordinato per `aggiunto_il` decrescente.
  Intestazione del gruppo: pallino colore della lezione (stessa funzione `color(id)` di oggi, spostala in `grouping.ts`),
  «2 dic · Titolo della lezione» (data breve italiana senza anno se dell'anno corrente), a destra «3 file».
  Il titolo dell'intestazione è un link alla lezione.
- `tipo`: gruppi «PDF e slide», «Foto», «Audio», «Testo» in quest'ordine.
- `nessuno`: lista piatta per `aggiunto_il` decrescente (com'è oggi).
- Sezione «Da continuare» SEMPRE in cima (in tutte le modalità) con i file che hanno `da_continuare`: riquadro con
  bordo e fondo `warning` tenue, copertina, nome, «Usate pag. 1–100 di 206 · prossima: 101», barra di avanzamento
  (pagine usate / totali) in `warning`, pulsante «Continua» che seleziona il file e apre `AddPanel` in modo `source`
  con l'intervallo già precompilato (come oggi fa `da_continuare`). Questi file compaiono anche nel loro gruppo.

### Foto raggruppate
- Dentro ogni gruppo (in modalità `lezione` e `tipo`), le righe di tipo `immagine` diventano UNA riga «N foto»
  (se N ≥ 2; con 1 foto resta la riga normale) con: copertina = prima foto, testo «12 foto · aggiunte il 30 nov»,
  e sotto una striscia di miniature (le prime 6 + riquadro «+N»). Nel gruppo «Non ancora in una lezione» le foto si
  raggruppano per giorno di `aggiunto_il`.
- Clic sulla riga «N foto» → nel dettaglio la vista «Foto» (punto 5). Clic su una miniatura della striscia → dettaglio
  di quella foto.
- Nome visualizzato di una singola foto: se il nome è del tipo `WhatsApp Image AAAA-MM-GG at HH.MM.SS (k).jpeg`
  mostra «Foto WhatsApp · 30 nov, 20:46» (funzione `displayName` in `grouping.ts` con test); il nome originale resta
  come `title` e nel dettaglio sotto il titolo.

### Riga di un file
- Copertina 64 px di larghezza = miniatura pagina 1 (forma reale, `object-cover` con altezza max 48 px) per slide,
  testo e immagini; per l'audio l'icona attuale in un riquadro 64×48.
- Riga 1: nome (troncato). Riga 2 (meta, plurali corretti con una funzione `plural(n, 'pagina', 'pagine')`):
  «249 pagine · 19,3 MB» oppure «42 min» per l'audio. Il conteggio lezioni NON è più in riga 2.
- A destra: pagine usate dalla lezione del gruppo («pag. 1–120», «tutte») oppure «anche in N altre»;
  nel gruppo «Non ancora in una lezione» un badge «Nuovo» se `aggiunto_il` è degli ultimi 7 giorni.

## 4. Barra in alto

- Ricerca (placeholder «Cerca per nome, lezione o testo»), select materia (come oggi), select «Raggruppa».
- Sotto: chip con testo e conteggio al posto delle 5 icone: «Tutti 292», «PDF e slide 38», «Foto 246», «Audio 6»,
  «Testo 2» (conteggi dalla lista già filtrata per materia e ricerca, non per tipo: calcolali sul risultato senza filtro
  `tipo`, quindi il filtro per tipo si applica nel frontend e la query non passa più `tipo`). Chip attivo: fondo
  `acc`/testo `link` come i pulsanti attivi di RT. A destra chip «Non usati N» (file senza lezioni) che filtra.
- Plurali ovunque: «1 pagina», «1 lezione», «1 file».

## 5. Pannello di dettaglio

File singolo:
- Testata: copertina 96 px, nome (h1 come oggi), sotto «PDF di slide · 249 pagine · 19,3 MB · aggiunto il 25 nov»
  (tipo in parole: «PDF», «PDF di slide» se `estrai`/formato orizzontale, «Presentazione», «Foto», «Audio», «Testo»;
  se incerto usa l'estensione). Per foto con nome WhatsApp il nome originale qui in piccolo.
- Menu ⋯ (usa `MenuButton` di `components/ui/menu.tsx`) con «Elimina file» (stessa regola `unavailable` di oggi e
  stesso ConfirmDialog, aggiungendo il testo «Le lezioni che lo usano restano intatte» solo se non usato).
- Pulsanti con testo: primario «Aggiungi a una lezione…» (= modo `source` di oggi), e se `da_continuare`
  un secondo «Continua da pag. N».
- «Usato in» SUBITO sotto i pulsanti: una riga per lezione (pallino colore, titolo link, a destra «2 dic · pag. 1–120»),
  più l'ultima riga «Pagine non ancora usate · pag. 201–249» in `warning` se ce ne sono (calcolata in frontend da
  `pagine` del dettaglio con `lezione_id === null` e non ignorate, compressa con `compressPages`). Fa da legenda dei
  colori della barretta sotto le miniature. Togli la lista lezioni che oggi sta in fondo.
- «Pagine» con interruttore segmentato «Griglia | Una alla volta» (testo, non solo icone) e la griglia del punto 1.
  Selezione e barra di selezione come oggi, ma la `SelectionBar` mostra il testo dei pulsanti principali:
  «Usa come media», «Ignora/Non ignorare»; Informazioni, Ritaglia, Elimina per sempre in un menu ⋯ della barra.
- Una foto singola (`tipo === 'immagine'` e 1 pagina): niente interruttore e niente griglia, solo l'immagine grande
  (object-contain, max-h 420 px) con Ritaglia e Informazioni come pulsanti sotto.
- Audio: come oggi (durata e inizio della trascrizione).

Vista «Foto» (clic sulla riga «N foto»):
- Titolo «12 foto», sotto «aggiunte il 30 nov · in Patologia dei vasi…».
- Griglia delle foto (miniature, forma reale di ciascuna, `minmax(140px,1fr)`), selezione multipla con la stessa
  `selectPage` di `selection.ts` (clic, Shift, ⌘/Ctrl) e barra di selezione «N foto selezionate» con
  «Usa come media» (chiama `addToMedia(sha, lessonId, [1])` per ciascuna foto, in sequenza) e «Elimina» (ConfirmDialog,
  `archiveFilesApi.delete` per ciascuna non usata; quelle usate restano e lo dice un Alert).
- Doppio clic su una foto → dettaglio di quella foto. Pulsante indietro «‹ 12 foto» nel dettaglio della foto per tornare.

## 6. AddPanel

- Resta com'è nella logica; aspetto da pannello Impostazioni: etichette sopra i campi («Lezione», «Pagine», «Uso»),
  pulsanti «Annulla» / «Aggiungi». Con `?da=<lezione>` la lezione di origine è preselezionata (come oggi).
- NON aggiungere qui i marcatori Inizio/Fine sulla griglia (arrivano col piano anteprime; verranno unificati dopo).

## 7. Stile e layout

- Tema e token esistenti (`bg-card`, `bg-muted`, `border`, `text-link`, `--acc`, `--warning(-soft)`), nessun colore nuovo
  a parte quelli già nel file. Gruppi separati da spazio (gap 20 px), intestazioni 13 px `text-muted-foreground`.
- Su schermo stretto (< md) lista e dettaglio restano impilati come oggi; il divisore ridimensionabile resta.
- Skeleton di lista e dettaglio aggiornati alla nuova forma (riga con copertina).
- Accessibilità: righe e chip sono `button` con `aria-pressed`; la striscia di foto è `aria-hidden` (la riga ha
  l'etichetta «12 foto, 30 novembre»).

## 8. Test

- vitest: `grouping.ts` (raggruppamento per lezione con file in più lezioni, foto ≥2 raggruppate, «Non ancora in una
  lezione» per giorno, `displayName` WhatsApp, `plural`), `ArchivePage.test.tsx` aggiornato (chip con conteggi,
  sezione Da continuare con Continua che apre AddPanel precompilato, menu ⋯ Elimina, vista Foto con selezione).
- pytest: miniature (punto 1), campi nuovi di `row` (punto 2).
- `npm run typecheck`, `npm run lint`, `npm run check:bundle` (senza alzare il budget), pytest dei file toccati.
