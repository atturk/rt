# Piano agy 4.3.12 — «Materiali non collocati» spostati in Arricchimento + filtro collocati

Ramo: `agy/4.3.12-non-collocati` (base: `claude/rt-4.3.12-beta` b78cf4f = 4.3.12b3).
Regole: solo codice + test automatici (vitest/pytest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt o
Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo scegli
l'opzione scritta qui. Commit e push sul tuo ramo. Testi dell'interfaccia in italiano.

Contesto (lezione reale 95, 57 foto WhatsApp di slide): 49 collocate, 8 «non collocate» con probabilità migliore
0.57–0.69 (soglia 0.7). Oggi le pagine non collocate compaiono in un riquadro dei Dettagli (SourcesSection.tsx,
«Materiali non collocati», senza anteprima, nome troncato, «Sezione N») e ANCHE nella galleria «Media della lezione»
di Arricchimento, solo sbiadite. Decisione di Attilio: tutto in Arricchimento, con un filtro.

File principali: `frontend/src/components/lesson/panels/SourcesSection.tsx`, `EnrichmentPanel.tsx`, `MediaGallery.tsx`,
`mediaGalleryUtils.ts`, `rt/api/routers/images.py`, `rt/pipeline/material_mapping.py` e relativi test.

## 1. Togliere il riquadro dai Dettagli

- Rimuovere il blocco «Materiali non collocati» (`data-testid="unplaced-materials"`) da `SourcesSection.tsx` e i test che lo
  cercano. Il campo `unplaced` dell'API sources può restare (non rompere i client), ma il frontend non lo usa più.

## 2. API immagini: segnare le voci da collocare

In `rt/api/routers/images.py`, `LessonImage` riceve due campi nuovi:
- `unplaced: bool = False` — True se la pagina è nell'elenco `unplaced` di `material_state` (stesso file letto da
  `rt/services/sources_view.py`), confrontando `(source_id, page)`, oppure se la descrizione ha `unplaced: True`.
- `suggested_macro: Optional[str] = None` — il `macro_id` dell'elenco `unplaced` (la sezione più probabile).
Una voce con `in_document=True` NON è mai `unplaced` (l'utente l'ha già messa nel testo).
- Pagine senza immagine (solo testo): oggi `list_images` le serve con un URL a un png che può non esistere. Se la pagina
  non ha `immagini`, aggiungere `text_excerpt: str` (primi ~300 caratteri del testo della pagina) e lasciare `url` vuoto;
  il frontend mostra una scheda di testo (punto 4).
- Rigenerare `frontend/src/api/schema.d.ts` come fanno gli altri piani (o aggiornarlo a mano coerente).
- Test pytest: lezione finta con material_state con 1 collocata, 1 non collocata (macro "2"), 1 non collocata già
  trascinata nel testo → flag corretti.

## 3. Filtro «Collocati / Da collocare / Tutti» nella barra di «Media della lezione»

In `EnrichmentPanel.tsx` la barra ha già `filter-all` (LayoutGrid) e `filter-undescribed` (CircleDot). Aggiungere un
TERZO filtro con lo stesso stile `IconButton` e badge numerico:
- `mediaFilter` diventa `'all' | 'undescribed' | 'placed' | 'unplaced'`.
- Un pulsante che apre un piccolo menu (stesso componente menu già usato nel pannello, se c'è; altrimenti un ciclo al click)
  con tre voci: «Tutti», «Nel testo» (in_document true), «Da collocare» (unplaced true OPPURE in_document false per
  pagine di materiali). Icona `MapPin` (attivo quando il filtro non è «Tutti»), tooltip «Mostra: <voce>».
  Badge = numero di «Da collocare» (colore warning, come il badge «Da descrivere»), nascosto se 0.
- I filtri «Da descrivere» e collocazione si combinano (AND). Il pulsante LayoutGrid «Tutti» azzera entrambi.
- `data-testid`: `filter-placement`, voci `filter-placement-all|placed|unplaced`, badge `unplaced-count`.
- Ricordare la scelta per lezione non serve: stato locale come oggi.

## 4. Celle della galleria per le voci da collocare

In `MediaGallery.tsx` (`MediaCell`):
- Se `img.unplaced`: etichetta sotto la miniatura «Da collocare» + «· forse sez. N» se c'è `suggested_macro`
  (stile `text-warning`), al posto dell'unità. Niente più opacità ridotta per queste (si devono vedere): l'opacità 70%
  resta per le altre non usate.
- `aria-label` aggiornato: «… da collocare, forse sezione N: trascinala nel testo».
- Gruppi (`groupMediaImages`): nessun cambiamento di raggruppamento, ma nel conteggio del gruppo aggiungere
  «· N da collocare» quando N>0 (accanto a «X usate su Y»).
- Scheda di testo per pagine senza immagine (`text_excerpt`): stesso riquadro, sfondo `bg-muted`, icona `FileText`,
  testo `text-[11px] line-clamp-6`. Trascinabile: il drag inserisce il testo (stessa logica che aveva SourcesSection:
  `text/plain` = testo, niente RT_MEDIA_DRAG_TYPE).
- Il drag delle immagini resta quello attuale (già gestisce `material:` non ancora in assets).
- Una riga di aiuto sotto la barra, SOLO quando il filtro è «Da collocare» e ci sono voci:
  «RT non era abbastanza sicuro di dove metterle: trascinale nel punto giusto del testo.» (`text-meta text-muted-foreground`).
- Vitest: filtro placed/unplaced, combinazione con undescribed, badge, etichetta «forse sez.», scheda di testo.

## 5. Collocazione automatica per le pagine in dubbio di poco (sequenza)

In `rt/pipeline/material_mapping.py`, DOPO la classificazione di tutte le pagine (dove esistono `classified_records`),
un secondo passaggio sulle pagine `unplaced` che hanno `_best_prob >= 0.5` (salvare anche la migliore sottounità
in `page["_best_unit"]` in `classify_material_page` prima del return «non collocata»):
- Ordine della sequenza: per un PDF/PPTX le pagine della stessa fonte in ordine di numero; per le foto (fonti `immagine`)
  tutte le fonti foto della lezione ordinate per (data/ora da `_photo_shot_datetime` o nome, poi suffisso «(n)» dei nomi
  WhatsApp con «nessun suffisso» = 0, poi nome).
- Vicini = la pagina collocata precedente e la successiva nella sequenza (saltando le altre non collocate e le
  fuori tema / introduttive).
- Si colloca in `_best_unit` se: è uguale all'unità di almeno un vicino, OPPURE nell'ordine dell'outline sta tra l'unità
  del vicino precedente e quella del successivo (estremi inclusi). Altrimenti resta non collocata.
- Log api.log: `📎 Materiale <file> p.<n>: in dubbio (<prob>) → sottounità <id> (per sequenza)`.
- Non abbassare la soglia generale.
- `_parse_datetime_from_name`: riconoscere anche «WhatsApp Image 2026-11-30 at 20.46.08 (3).jpeg» (formato
  `YYYY-MM-DD at HH.MM.SS`). Test.
- Pytest con i dati reali della lezione 95 (dalla riga di log, 57 foto): ricostruire le probabilità in mock e verificare
  che 20.46.13 (3) (3.4, 0.68, vicino 3.4) e 20.46.12 (2) (3.1, 0.57, vicino 3.1) vengano collocate e che una pagina con
  best 0.45 resti non collocata. Probabilità reali in coda a questo file.

## Dati reali (lezione 95, esito attuale → unità)
08 (3)→1.4 · 08 (1)→1.2 · 08 (2)→1.2 · 08 (4)→1.5 · 08 (5)→1.5 · 08 (6)→1.6 · 08→NC(1.1 0.68) · 09 (1)→1.7 · 09 (2)→1.7 ·
09 (3)→1.7 · 09 (4)→macro 1 · 09 (5)→1.4 · 09 (6)→NC(2.2 0.69) · 09 (7)→2.3 · 09 (8)→2.3 · 09→1.6 · 10 (1)→2.4 ·
10 (2)→2.5 · 10 (3)→2.5 · 10 (4)→2.6 · 10 (5)→NC(2.4 0.65) · 10 (6)→2.7 · 10 (7)→2.7 · 10 (8)→2.8 · 10 (9)→2.8 · 10→2.4 ·
11 (1)→NC(3.2 0.67) · 11 (2)→2.9 · 11 (3)→NC(3.5 0.68) · 11 (4)→3.1 · 11 (5)→3.2 · 11 (6)→3.2 · 11 (7)→3.2 · 11 (8)→3.1 ·
11→2.9 · 12 (1)→3.1 · 12 (2)→NC(3.1 0.57) · 12 (3..8)→3.4 · 12→3.3 · 13 (1)→3.4 · 13 (2)→3.4 · 13 (3)→NC(3.4 0.68) ·
13 (4)→3.4 · 13 (5)→3.5 · 13 (6)→3.6 · 13 (7)→3.5 · 13 (8)→3.5 · 13→NC(3.4 0.69) · 14 (1)→3.5 · 14 (2)→3.6 · 14 (3)→3.6 · 14→3.5
(nomi abbreviati: «08 (3)» = «WhatsApp Image 2026-11-30 at 20.46.08 (3).jpeg»)
