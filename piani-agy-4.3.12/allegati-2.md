# Piano agy 4.3.12b3 — Nuova lezione, allegati: secondo giro

Ramo: `agy/4.3.12-allegati-2` (base: `claude/rt-4.3.12-beta` 7b36cea0 = 4.3.12b2).
Regole: solo codice + test automatici (vitest/pytest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt o
Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo scegli
l'opzione scritta qui. Commit e push sul tuo ramo. Testi dell'interfaccia in italiano.
Contesto: primo giro in piani-agy-4.3.12/anteprime-allegati.md (PR #216, già nella beta).

File: `frontend/src/components/sources/SourceControls.tsx`, `SourcePreview.tsx`, `PdfPages.tsx`, `ArchiveFileBadge.tsx`,
`frontend/src/components/lessons/NewLessonDialog.tsx`, `frontend/src/lib/sourceDefaults.ts`, `frontend/src/api/archive.ts`
e i relativi test.

## 1. Barra delle opzioni: una riga sola, con didascalie

Oggi i gruppi sono pulsanti senza titolo e l'intervallo pagine (Da/A) va a capo su una seconda riga, spostando giù
anteprima e selezione quando compare. Nuova barra (`data-testid="source-layer"`), UNA riga da `sm` in su
(`sm:flex-nowrap`), altezza costante sia con «Tutte» sia con «Intervallo»:

- Ogni gruppo ha sopra una didascalia di UNA parola, piccola (`text-[10px] uppercase tracking-wide text-muted-foreground`),
  allineata a sinistra del gruppo. Componente comune `OptionGroup({ caption, children })` attorno a `Segmented`.
  - Estrai (Testo / Testo e immagini / Solo immagini) → **«Contenuto»**
  - Uso (Guida / Contesto / Integra) → **«Ruolo»**
  - Affidabilità → **«Affidabilità»**
  - Pagine → **«Pagine»**
- Togliere l'etichetta testuale accanto al gruppo Uso («Contesto», «Guida», «Misto», «—»): il valore si capisce dal pulsante
  attivo e dal tooltip. Lo stato «misto» resta: nessun pulsante attivo.
- **Affidabilità con icone** (stessa forma degli altri gruppi, `IconButton` con tooltip):
  Alta = `ShieldCheck` («Affidabilità alta»), Normale = `Shield` («Affidabilità normale»), Bassa = `ShieldAlert`
  («Affidabilità bassa»). Aggiornare anche i badge sulla miniatura (`SourceBadges`): alta → `ShieldCheck`, bassa → `ShieldAlert`
  (normale nessun badge, come oggi). Tenere gli stessi `aria-label`/`data-testid` dove i test li usano o aggiornare i test.
- **Pagine compatto**: i due pulsanti Tutte (`Files`) / Intervallo (`Brackets`) e, solo in Intervallo, subito a destra DENTRO
  lo stesso blocco, due campi piccoli `h-7 w-10 text-center tabular-nums` senza frecce (CSS che nasconde gli spinner di
  `input[type=number]`) separati da «–»: `[ 4 ]–[ 11 ]`, con `aria-label` «Da» e «A» (i test li cercano così). Niente parole
  «Da»/«A» visibili. Il blocco ha larghezza fissa riservata anche in «Tutte» (i campi in quel caso sono assenti ma lo spazio
  resta, es. `min-w-[...]`), così la riga non cambia larghezza e non va a capo quando si passa a Intervallo.
- Cestino a destra (`ml-auto`) come oggi.
- Sotto `sm` (finestre strette) la riga può andare a capo come oggi.

## 2. Anteprima PDF: griglia o pagina singola

Nell'intestazione di «Anteprima» (accanto al pulsante comprimi) due pulsanti piccoli e discreti, solo per PDF/PPTX:
`LayoutGrid` («Griglia») e `RectangleHorizontal` («Pagina singola»), `size-6`, icona `size-3.5`, `text-muted-foreground`,
attivo con `bg-muted text-foreground`, nessun bordo. Scelta ricordata con `usePreference('sources.preview.view', 'griglia')`.

Vista **Pagina singola**:
- Una pagina grande, larghezza piena dell'area anteprima, altezza massima ~420 px (`object-contain`), disegnata con
  `pdfSession.renderPage(file, n, larghezzaReale)` (larghezza del contenitore, misurata con ResizeObserver, arrotondata a
  multipli di 100 px per riusare la cache). PPTX senza immagini: riquadro grande con «Diapositiva N».
- Sotto: barra minimale centrata `‹  4 / 25  ›` (pulsanti icona piccoli `ChevronLeft`/`ChevronRight`); frecce ←/→ della
  tastiera quando il focus è nell'anteprima; la pagina corrente parte dall'Inizio se c'è, altrimenti dalla 1.
- Marcatori Inizio/Fine: stessa logica della griglia (`clickPage`/`removeMark` di pageMarks.ts): clic sulla pagina grande =
  marca quella pagina; badge «Inizio»/«Fine» con × in alto a sinistra; se la pagina è dentro l'intervallo, bordo/sfondo
  evidenziati come nella griglia. Sotto il contatore una riga piccola «Intervallo 4–11» quando c'è.
- Passando da una vista all'altra: la griglia scorre alla pagina corrente della vista singola, la vista singola apre la
  pagina dell'Inizio (o la 1).
- Stato della pagina corrente locale a SourcePreview, azzerato quando cambia file.

## 3. Icona dell'archivio sopra il nome del file

`KnownBadge` è `absolute bottom-1 left-1` rispetto al contenitore della miniatura (che include il nome) e finisce sopra il
nome. Spostarla DENTRO il riquadro della miniatura, in alto a sinistra (`top-1 left-1`), con lo stesso fondino dei badge
(`rounded bg-card/80 p-0.5`), così non tocca né il nome né i badge in basso a destra. Controllare gli altri usi di
`KnownBadge`/`ArchiveFileBadge` (es. AddSourceDialog) che il posizionamento resti giusto lì.

## 4. Guida predefinita: gerarchia

Oggi senza audio la guida predefinita è il primo file con testo nell'ordine della lista (spesso una foto). Nuova regola, solo
finché l'utente non sceglie a mano una guida (`selectedPrimaryMaterialName`), funzione pura `defaultGuide(items)` in
`sourceDefaults.ts` con test:
1. registrazione audio (già così: con audio la guida è l'audio);
2. testi (DOCX, TXT, MD): il più lungo;
3. PDF e PPTX: il più lungo;
4. immagini: la prima nella lista.
Si considerano solo i file con testo (`estrai !== 'solo_immagini'`). «Più lungo» = `pagine_totali` maggiore (dai facts);
se manca, `file.size`; a parità vince il primo nella lista. Mentre i facts arrivano la guida può cambiare: va bene.
- Per avere le pagine anche di TXT/MD, `fileFacts` chiama `inspect` anche per .txt e .md (oltre a .docx).
- Il server (`rt/services/materials_lesson_service.py`) ripiega già su `documents[0]` se `principale` manca: lasciarlo, ma
  il frontend deve SEMPRE mandare `principale` quando non c'è audio e c'è almeno un materiale (oggi è vero finché esiste un
  file con testo, e la guida non può passare a «Solo immagini»: verificarlo con un test anche nella modifica in massa).
- Test vitest: foto + PDF 10 pag + PDF 30 pag → guida il PDF da 30; foto + PDF + DOCX corto → DOCX; solo foto → la prima;
  scelta manuale di una foto come guida rispettata anche se c'è un PDF.

## 5. Test e controlli
`npm run typecheck`, `npm run lint`, `npm test`, `npm run build && npm run check:bundle` (budget invariato),
`pytest tests/test_api_archive.py`. Aggiornare i test esistenti di NewLessonDialog/SourceControls che cercano «Alta»/
«Normale»/«Bassa» come testo o l'etichetta «Contesto» accanto al gruppo.
