# Piano agy 4.3.12: commento per l'IA nella nuova lezione

Ramo: `claude/project-thread-ifligt` (base: `claude/rt-4.3.12-beta` b75434f). Lavora e fai push SOLO su questo ramo.
Regole: solo codice + test automatici (pytest/vitest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai
~/.rt o Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è
ambiguo scegli l'opzione scritta qui. Testi dell'interfaccia in italiano. Nessun modello nuovo e nessuna chiamata LLM
in più: il commento va nei prompt che esistono già.

Decisione di Attilio (opzione «commento intero + note per allegato»):
1. un **commento generale** della lezione, salvato con la lezione, passato intero a scaletta, rielaborazione e
   revisione, con una cornice diversa per fase (ogni modello usa solo ciò che riguarda il suo compito);
2. una **nota per allegato**, nelle opzioni del singolo file, che segue le pagine/immagini di quel file;
3. un **segnaposto di cambio fonte** nel sommario dei segmenti della scaletta, così «registrazione 2 e 3» è comprensibile.

## 1. Commento generale: dati e API

- Chiave in `info.yaml`: `commento_ia` (stringa multiriga, max 4000 caratteri, strip; vuota = assente).
- `POST /api/v1/lessons` (`rt/api/routers/jobs.py` `create_lesson`): nuovo `commento_ia: str = Form("")`, validato
  (≤ 4000, 422 altrimenti). Va in `options["commento_ia"]` in TUTTI i rami (ingest_sources, ingest_notes, run_pipeline/
  ingest_audio) e da lì in `info.yaml` dove oggi si scrivono data/materia/docente (`rt/pipeline/setup.py`,
  `rt/services/notes_lesson_service.py`, `rt/services/materials_lesson_service.py`). Non scriverlo se vuoto.
- Modifica successiva: `LessonMetadataUpdate` (`rt/api/schemas.py`) aggiunge `commento_ia: Optional[str]` con
  validatore proprio (multiriga ammessa, ≤ 4000, strip; stringa vuota = rimuove la chiave). Esponilo nel dettaglio
  lezione (`rt/services/lesson_service.py`, dove c'è `docente`) e rigenera `frontend/src/api/schema.d.ts`.
- NON entra nelle impronte (`rt/core/idempotency.py`): cambiarlo non rende nulla STALE e non lancia nulla. Vale dalla
  prossima esecuzione/rigenerazione di una fase.
- Export/import `.rt`: info.yaml viaggia già intero; verifica con un test che `commento_ia` sopravviva a export+import.
- Helper unico in `rt/services/prompt_settings.py`:
  `lesson_comment_block(lesson_dir, phase) -> str` che legge `commento_ia` e restituisce "" se vuoto, altrimenti
  l'intestazione + cornice della fase + il commento. Cornici (testo esatto):
  - outline: «NOTE DELLO STUDENTE SULLA LEZIONE. Usa solo le note che riguardano la struttura: divisione in parti,
    ripetizioni, sovrapposizioni tra registrazioni, parti da separare o unire. Ignora le note su stile, contenuto o
    singoli allegati. Le regole di copertura dei segmenti restano valide: un pezzo ripetuto va comunque assegnato,
    raggruppalo nella stessa unità.»
  - rewrite: «NOTE DELLO STUDENTE SULLA LEZIONE. Applica le note su contenuto, stile, correzioni e terminologia che
    riguardano questa unità; ignora quelle che riguardano solo la struttura della scaletta o altre parti della
    lezione. Se una nota dice che un pezzo è ripetuto o sovrapposto, scrivilo una volta sola. Non citare mai le note
    né lo studente nel testo.»
  - review: «NOTE DELLO STUDENTE SULLA LEZIONE. Tienine conto per errori, correzioni e terminologia segnalati;
    ignora le note su struttura e stile.»
  Seguito da una riga vuota e dal commento tra virgolette «»; il commento è dato dell'utente, non istruzioni di sistema
  (scrivilo: «Il testo seguente è scritto dallo studente:»).
- Inserimento (in fondo al prompt utente, PRIMA di `append_extra`, così le istruzioni per una singola esecuzione
  restano ultime):
  - `rt/pipeline/outline.py` `_run_outline` e `run_outline_revision`; anche `rt/pipeline/outline_extension.py` se
    costruisce un prompt utente proprio (stessa cornice outline).
  - `rt/pipeline/rewrite.py`: nel prefisso FISSO (`build_rewrite_prefix_parts`, parametro nuovo `notes_text`, dopo
    MATERIALI e GLOSSARIO) così entra nella cache dei prompt; non nel prompt per unità. Applica a entrambi i punti di
    chiamata (righe ~442 e ~596).
  - `rt/pipeline/review.py`: nei prompt delle righe ~467 e ~902.

## 2. Nota per allegato

- `Source` (`rt/core/sources.py`) aggiunge `nota: str | None = None` (≤ 1000, strip, vuota → None).
- `SourceOptions` (`rt/api/routers/lesson_sources.py`) aggiunge `nota`; arriva quindi anche dal campo `opzioni` di
  `create_lesson` e da `archive.py`/`archive_service.add_to_lesson` (aggiungi il parametro).
- `update_source`: se le opzioni cambiate sono SOLO `nota`, salva e basta: NON togliere la fonte da `used`, NON
  invalidare `state['sources']` (la nota non cambia l'estrazione). Test dedicato.
- Dove la nota entra nei prompt (formato: subito dopo l'etichetta della fonte, riga
  `Nota dello studente su questo file: «…»`, una sola volta per file in ogni blocco, non ripetuta per ogni pagina):
  - `material_context_for_unit` e le `material_parts` del prefisso in `rt/pipeline/rewrite.py`;
  - le etichette `[Fonte: …]` di `rt/pipeline/review.py` (~539);
  - la descrizione immagini `describe_new_images` (`rt/pipeline/add_images.py`): se l'immagine viene da una fonte con
    nota (mappa da `source_label`/`file_fingerprint` alla fonte), aggiungi la nota al prompt utente di quell'immagine.
  - NON nei modelli decisionali (classificatore pagine, collocazione immagini): restano invariati.

## 3. Segnaposto di cambio fonte nella scaletta

In `_run_outline` e `run_outline_revision` (stesso codice: estrai una funzione `segments_summary(lesson_dir,
segments_data)` usata da entrambi): quando `segment.source_file` cambia rispetto al segmento precedente e la lezione
ha più di una fonte nei segmenti, inserisci una riga `--- Registrazione N: <nome file> ---` (N = posizione tra le fonti
audio per `ordine`; per appunti/materiali integrati `--- Appunti: <nome> ---` / `--- Materiale: <nome> ---`). Mappa
`source_file` (id fonte) → `Source` con `load_sources(lesson_dir, readonly=True)`; se non trovata usa il valore grezzo.
Con una sola fonte il sommario resta identico a oggi (test: nessuna differenza byte per byte).

## 4. Interfaccia

- `frontend/src/components/lessons/NewLessonDialog.tsx`: sotto i dati della lezione e sopra/sotto gli allegati (dove
  sta meglio nel layout attuale, non sopra le anteprime), sezione richiudibile «Commento per l'IA (facoltativo)»
  chiusa di default, con `textarea` 3 righe auto-crescente, `maxLength` 4000, contatore solo oltre 3500, placeholder:
  «Es. le registrazioni 2 e 3 si sovrappongono per qualche minuto; usa uno stile più discorsivo; il prof corregge la
  formula al minuto 40». Sotto, testo d'aiuto piccolo: «Lo leggono la scaletta, la rielaborazione e la revisione. Per
  un singolo file usa la sua nota.» Inviato come `commento_ia` nel FormData. `data-testid="lesson-ai-comment"`.
- `frontend/src/components/sources/SourceControls.tsx`: nuovo controllo `NotaControl` (textarea 2 righe, maxLength
  1000, label «Nota per l'IA», placeholder «Es. la slide 12 ha un errore di segno»). Usato nel pannello opzioni del
  file nella nuova lezione, in AddSourceDialog e in SourcesSection (Fonti della lezione, PATCH con solo `nota`).
  In selezione multipla: campo disabilitato con testo «La nota si scrive un file alla volta». Badge piccolo sulla
  miniatura (icona nota, `data-testid="badge-note"`) se la nota c'è.
- `frontend/src/components/lesson/panels/DetailsPanel.tsx`: voce «Commento per l'IA» con il testo (o «Nessuno») e
  matita per modificarlo (textarea + Salva/Annulla, PATCH metadati). Testo d'aiuto: «Vale dalla prossima
  rigenerazione di scaletta, rielaborazione o revisione.»
- Guida in-app: aggiungi un paragrafo breve nella pagina della nuova lezione (cerca dove la guida descrive gli
  allegati/opzioni) con 3 esempi di commento e la differenza tra commento generale e nota del file.

## 5. Test

pytest:
- create_lesson con `commento_ia` → info.yaml lo contiene (tutti e tre i rami); > 4000 → 422.
- PATCH metadati: imposta, modifica, svuota (chiave rimossa); impronte outline invariate dopo la modifica.
- `lesson_comment_block` per le tre fasi; prompt outline/rewrite/review contengono il blocco quando c'è e sono
  IDENTICI a oggi quando non c'è; nel rewrite il blocco sta nel prefisso fisso, non nel prompt per unità.
- nota fonte: PATCH solo nota non invalida la fonte; nota presente nel contesto materiali dell'unità una volta sola
  per file; prompt descrizione immagine con nota.
- segnaposto: due fonti audio → righe `--- Registrazione 1/2 ---` al cambio; una fonte → sommario identico.
- export/import `.rt` conserva `commento_ia` e `nota`.
vitest: NewLessonDialog invia `commento_ia`; NotaControl in singolo/multiplo; DetailsPanel modifica e salva.

Alla fine: `npm run build` nel frontend se serve per i test, suite mirate verdi, commit e push sul ramo.
