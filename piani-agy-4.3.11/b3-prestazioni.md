# agy 4.3.11b3 — prestazioni, IA, LibreOffice (ramo agy/4.3.11-b3-prestazioni)

Fonte completa: piani-agy-4.3.11/b3-segnalazioni.md (leggi solo le sezioni qui sotto). L'altro agy fa A (avvio) e U (interfaccia) su agy/4.3.11-b3-app: tu NON toccare rt/window.py, rt/desktop.py, rt/tray_windows.py, wizard.tsx, advanced.tsx.
Eccezione: I1 tocca la guidata solo lato backend (assegnazione del classificatore quando la guidata salva le fasi); se serve il frontend della guidata, limita la modifica al minimo.

Regole (valgono per tutto):
- Scrivi solo codice e test; niente verifiche visive, niente Playwright interattivo, niente avvio dell'app reale.
- Test e script NON devono mai toccare i dati reali: usa sempre RT_DATA_DIR, HOME e USERPROFILE temporanei e keyring nullo (PYTHON_KEYRING_BACKEND=keyring.backends.null.Keyring). Mai ~/.rt, ~/Library/Application Support/RT o il Portachiavi.
- Testi per l'utente in italiano semplice, senza termini interni (route, job, recall, provider).
- Ambiguità: scegli l'opzione indicata (via libera di Attilio alle opzioni consigliate).
- Alla fine: cd frontend && npm run typecheck && npm run lint && npx vitest run && npm run build && node scripts/check-bundle-size.mjs; poi python3 -m pytest -q -n auto (tutta la suite). Correggi ciò che fallisce. Un solo commit (o pochi) e git push sul tuo ramo.
- Un altro agy lavora in parallelo su un altro ramo con le altre sezioni: non toccare i file della sua parte se non serve.

Ordine: P (tutta, con i test P6), I1, L1-L3, poi I2-I6, L4.

## P. Prestazioni delle schermate (W31, W32, W35, W36, W37) — profilazione cProfile sul PC

Misure a PC scarico (i7-6700K): Domande della lezione 8,9 s, Ripasso 3,4 s, Apri lezione 2,0 s. Obiettivo: ogni schermata < 1 s.

P1. **source_update._read_state per domanda** (rt/pipeline/source_update.py, chiamato da previous_study.is_previous dentro question_view): recall_history con 135 domande rilegge e decodifica source_update.json (432 KB) 135 volte = 2,9 s su 3,1. Leggerlo una volta per richiesta (passarlo come argomento) e/o cache per (path, mtime_ns, size).

P2. **recall_context.lesson_context ricalcolato per unità** (via unit_relevance.recall_signal → _unit_hash): 19-38 chiamate per richiesta, 77.000 copy.deepcopy. Calcolarlo una volta per lezione per richiesta (cache per mtime dei file che legge); `recall_units.selected_unit_ids` chiamato una volta sola in next_question_for + pending_count; niente deepcopy della configurazione (leggi in sola lettura).

P3. **idempotency.check_phase_status / _get_segments_data** con deepcopy di modelli pydantic (110.000 oggetti, ~550 ms): tocca /lessons/{id}, /document, elenco lezioni e /recall/subject. Togliere la deepcopy (restituire dati immutabili o copiare solo ciò che si modifica) e memorizzare il risultato per l'impronta dei segmenti (mtime dei file).

P4. **count_lesson_images → materials.cached_pages** apre un JSON per pagina (58 file, ~1 s) in _lesson_summary: usare un indice/conteggio salvato nella cache del riepilogo delle lezioni.

P5. **Letture che si bloccano a vicenda durante la trascrizione** (W31: elenco 11 s, dettaglio 11 s, recall/next 15 s, finiscono tutte insieme): oltre a P1-P4, verificare che la trascrizione nel worker non tenga il processore con più thread del necessario (vedi I2) e che «Elenco lezioni: 1 ricalcolate, 10909 ms» non ricalcoli il riepilogo dentro la GET mentre la lezione è in lavorazione (servire quello in cache con stato «in lavorazione»).

P6. **Test di non regressione**: test pytest con una lezione finta da 150 domande e 30 unità che fallisce se recall_history, selection_view, next_question_for o lesson_document leggono source_update.json più di una volta o chiamano lesson_context più di una volta per richiesta (contatori con monkeypatch, non tempi).

## I. IA, trascrizione e registri (W23, W25, W26, W27, W30, W46)

I1. (W26, alta) **Classificatore non configurato dalla guidata**: tutte le 57 foto «errore classificatore: Invalid URL 'None'» e ripiego silenzioso. La guidata deve assegnare anche il classificatore (stessa connessione e modello consigliato, come le altre fasi); se comunque manca, saltarlo senza chiamarlo e scriverlo una volta nel log, non per ogni foto.

I2. (W25) Trascrizione ONNX: impostare `intra_op_num_threads` = core fisici (e `inter_op_num_threads`=1) nelle SessionOptions di onnxruntime; log della scelta. Oggi il worker usa ~3-4 core logici su 8 senza impostazioni esplicite.

I3. (W27) «Tipo consigliato non valido» per ogni unità nel worker.log: normalizzare i valori del modello (maiuscole, sinonimi) o ignorarli con una sola riga di log.

I4. (W23) api.log: una riga per ogni risposta 4xx/5xx (metodo, percorso, codice, ms, codice d'errore API), non solo per le richieste lente.

I5. (W30) phase_runs: salvare anche l'ora di inizio delle fasi.

I6. (W46) Verificare che il percorso della cartella di una lezione nel DB sia relativo alla cartella dati (oggi resolve_lesson_dir restituisce il percorso assoluto salvato): con una copia dei dati o una cartella spostata deve puntare alla copia.

## L. LibreOffice e presentazioni (W42, W43, W44, W47)

L1. (W42, già fatto in cd3e41f) DLL VC++ copiate accanto a soffice.exe. Aggiungere: la verifica finale del componente su Windows fa una **vera conversione headless** di un .pptx minimo (generato con python-pptx, incluso in RT) senza console: se fallisce, stato errore con il codice d'uscita nel log, non «pronto».

L2. (W47) Quella conversione di prova fa anche da **riscaldamento**: il primo avvio di soffice crea il profilo (39 s sul PC), i successivi 8,5 s. Farla subito dopo il download, con la card che dice «Preparo il convertitore…».

L3. (W43) Se la resa delle slide fallisce durante una lezione: avviso sulla lezione «Non sono riuscito a convertire le slide in immagini: RT ha usato solo il testo. Controlla Componenti di RT.» con link; codice d'uscita e stderr nel worker.log. Il lavoro resta riuscito (non è un errore della lezione), ma l'avviso si può chiudere (stesso meccanismo «Chiudi» della b2).

L4. (W44) Nella card: «Scaricati 376 MB · 1,6 GB su disco» invece di un solo numero ambiguo.
