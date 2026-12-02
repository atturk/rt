# Piano agy per 4.3.11b3: seconda tornata del collaudo su Windows (2026-12-02 mattina)

Fonte: `/mnt/project-files/collaudo-windows/segnalazioni.md` (W20-W47, con misure e profilazione).
Base: `claude/rt-4.3.11-beta` (b2, 7adc8e75) + commit cd3e41f di `claude/project-thread-y711gs` (W42, DLL VC++ per LibreOffice, già fatto e verificato a mano sul PC: da unire prima).
Regola: agy scrive solo codice e test; le verifiche su Windows le fa Claude con `collaudo-ui.py` (clic veri via WebView2 CDP).
Se un punto è ambiguo, scegli l'opzione indicata qui (Attilio ha dato via libera alle opzioni consigliate). Obiettivo: b3 collaudata e poi stable.

Ordine: P (prestazioni), A (avvio), L (LibreOffice), U (interfaccia), I (IA e registri).

---

## P. Prestazioni delle schermate (W31, W32, W35, W36, W37) — profilazione cProfile sul PC

Misure a PC scarico (i7-6700K): Domande della lezione 8,9 s, Ripasso 3,4 s, Apri lezione 2,0 s. Obiettivo: ogni schermata < 1 s.

P1. **source_update._read_state per domanda** (rt/pipeline/source_update.py, chiamato da previous_study.is_previous dentro question_view): recall_history con 135 domande rilegge e decodifica source_update.json (432 KB) 135 volte = 2,9 s su 3,1. Leggerlo una volta per richiesta (passarlo come argomento) e/o cache per (path, mtime_ns, size).

P2. **recall_context.lesson_context ricalcolato per unità** (via unit_relevance.recall_signal → _unit_hash): 19-38 chiamate per richiesta, 77.000 copy.deepcopy. Calcolarlo una volta per lezione per richiesta (cache per mtime dei file che legge); `recall_units.selected_unit_ids` chiamato una volta sola in next_question_for + pending_count; niente deepcopy della configurazione (leggi in sola lettura).

P3. **idempotency.check_phase_status / _get_segments_data** con deepcopy di modelli pydantic (110.000 oggetti, ~550 ms): tocca /lessons/{id}, /document, elenco lezioni e /recall/subject. Togliere la deepcopy (restituire dati immutabili o copiare solo ciò che si modifica) e memorizzare il risultato per l'impronta dei segmenti (mtime dei file).

P4. **count_lesson_images → materials.cached_pages** apre un JSON per pagina (58 file, ~1 s) in _lesson_summary: usare un indice/conteggio salvato nella cache del riepilogo delle lezioni.

P5. **Letture che si bloccano a vicenda durante la trascrizione** (W31: elenco 11 s, dettaglio 11 s, recall/next 15 s, finiscono tutte insieme): oltre a P1-P4, verificare che la trascrizione nel worker non tenga il processore con più thread del necessario (vedi I2) e che «Elenco lezioni: 1 ricalcolate, 10909 ms» non ricalcoli il riepilogo dentro la GET mentre la lezione è in lavorazione (servire quello in cache con stato «in lavorazione»).

P6. **Test di non regressione**: test pytest con una lezione finta da 150 domande e 30 unità che fallisce se recall_history, selection_view, next_question_for o lesson_document leggono source_update.json più di una volta o chiamano lesson_context più di una volta per richiesta (contatori con monkeypatch, non tempi).

---

## A. Avvio (W20) — misure b2 su PC pulito: 63 s dal «Fine» alla guidata; a caldo prima pagina 21 s

Sequenza b2: processo finestra 0 s → splash a 14 s (import prima della finestra) → dati preparati in 16,8 s (DB nuovo vuoto 12 s) → `--serve` lanciato solo a 32,5 s → API pronta +18,7 s → prima pagina 54 s → /settings 7,8 s e /components 8,1 s → guidata 62 s.

A1. **Splash nel primo secondo**: in `rt desktop` su Windows creare la finestra con la pagina statica locale PRIMA di importare il resto (oggi 14 s di import prima). Spostare gli import pesanti dopo `webview.create_window` o in un thread; misurare con `python -X importtime`.

A2. **Server in parallelo alla preparazione dei dati**: lanciare `--serve` come prima cosa (il piano b2 A2 non è stato fatto davvero: oggi parte dopo i dati). La preparazione dati (migrazioni, cartelle) la fa il server stesso, o la finestra in parallelo, con la splash che mostra la fase.

A3. **DB nuovo vuoto in 12 s**: capire perché (migrazioni applicate una per una con commit e fsync? Defender che scansiona ogni file creato?). Opzione consigliata: per un DB nuovo creare lo schema finale in una transazione unica e segnare tutte le migrazioni come applicate.

A4. **/settings e /components 8 s ciascuna** al primo caricamento mentre parte il worker: profilare; nessuna operazione costosa (scansione componenti, hash, chiamate di rete) nelle GET; /components con stato in cache.

---

## L. LibreOffice e presentazioni (W42, W43, W44, W47)

L1. (W42, già fatto in cd3e41f) DLL VC++ copiate accanto a soffice.exe. Aggiungere: la verifica finale del componente su Windows fa una **vera conversione headless** di un .pptx minimo (generato con python-pptx, incluso in RT) senza console: se fallisce, stato errore con il codice d'uscita nel log, non «pronto».

L2. (W47) Quella conversione di prova fa anche da **riscaldamento**: il primo avvio di soffice crea il profilo (39 s sul PC), i successivi 8,5 s. Farla subito dopo il download, con la card che dice «Preparo il convertitore…».

L3. (W43) Se la resa delle slide fallisce durante una lezione: avviso sulla lezione «Non sono riuscito a convertire le slide in immagini: RT ha usato solo il testo. Controlla Componenti di RT.» con link; codice d'uscita e stderr nel worker.log. Il lavoro resta riuscito (non è un errore della lezione), ma l'avviso si può chiudere (stesso meccanismo «Chiudi» della b2).

L4. (W44) Nella card: «Scaricati 376 MB · 1,6 GB su disco» invece di un solo numero ambiguo.

---

## U. Interfaccia (W22, W24, W34, W38, W39, W41, W45, W28, W29)

U1. (W45, alta) **Nessuna finestra nativa modale** dai pulsanti di Avanzate o dal resto dell'app su Windows: «Copia token» oggi apre un MessageBox «Token copiato» che blocca tutta la finestra (e può finire dietro RT). Sostituire con conferma nell'interfaccia («Copiato ✓» sul pulsante per 2 s). Cercare in rt/window.py e rt/desktop.py ogni MessageBox/ctypes.windll.user32.MessageBoxW/create_confirmation_dialog usato fuori dall'uscita e sostituirli con risposte all'interfaccia.

U2. (W38, alta) «Esci da RT» (Avanzate e /system/quit) deve chiudere anche la finestra: oggi ferma server e worker ma la finestra resta viva senza server. Stessa sequenza dell'Esci del vassoio.

U3. (W22, alta) Guidata › Connessione: riservare da subito lo spazio della riga «verifica in corso / ✓ Chiave valida» (il pulsante non si deve spostare); «Continua» premuto durante la verifica la aspetta e poi salva, con «Verifico la chiave…» sul pulsante.

U4. (W24, W34) La finestra consuma ~2 core mentre mostra l'avanzamento di un lavoro: polling ≥ 2 s, niente animazioni CSS infinite su elementi grandi, registro dei lavori aggiornato solo se cambia, tutto in pausa quando la finestra è nascosta o ridotta a icona (document.visibilityState).

U5. (W39) «Apri nel browser» disattivato: scrivere accanto il perché («Serve l'accesso dalla rete: attivalo in …») con link all'impostazione.

U6. (W41) Diagnostica: oltre al file, un riassunto nella pagina («Tutto a posto» / «2 problemi: …»).

U7. (W28) Guidata › Modello: nel catalogo nessun modello ha recommended=true (gpt-6-luna recommended:false). Verificare che il modello consigliato della guidata sia segnato come tale nel catalogo e mostrato con l'etichetta «Consigliato».

U8. (W29) Stima dei costi «non disponibile» con modello a prezzo noto (0,10/0,50 $ per M): usare i prezzi del catalogo.

---

## I. IA, trascrizione e registri (W23, W25, W26, W27, W30, W46)

I1. (W26, alta) **Classificatore non configurato dalla guidata**: tutte le 57 foto «errore classificatore: Invalid URL 'None'» e ripiego silenzioso. La guidata deve assegnare anche il classificatore (stessa connessione e modello consigliato, come le altre fasi); se comunque manca, saltarlo senza chiamarlo e scriverlo una volta nel log, non per ogni foto.

I2. (W25) Trascrizione ONNX: impostare `intra_op_num_threads` = core fisici (e `inter_op_num_threads`=1) nelle SessionOptions di onnxruntime; log della scelta. Oggi il worker usa ~3-4 core logici su 8 senza impostazioni esplicite.

I3. (W27) «Tipo consigliato non valido» per ogni unità nel worker.log: normalizzare i valori del modello (maiuscole, sinonimi) o ignorarli con una sola riga di log.

I4. (W23) api.log: una riga per ogni risposta 4xx/5xx (metodo, percorso, codice, ms, codice d'errore API), non solo per le richieste lente.

I5. (W30) phase_runs: salvare anche l'ora di inizio delle fasi.

I6. (W46) Verificare che il percorso della cartella di una lezione nel DB sia relativo alla cartella dati (oggi resolve_lesson_dir restituisce il percorso assoluto salvato): con una copia dei dati o una cartella spostata deve puntare alla copia.

---

## Fuori da questo piano
- W21 (firma del codice): thread installazione.
- Velocità assoluta della trascrizione sul PC del collaudo: il processore era surriscaldato (700 MHz); dopo I2 Claude rimisura a PC freddo.
- CHANGELOG/VERSION 4.3.11b3: li prepara Claude alla release.
