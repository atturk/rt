# agy 4.3.11b3 — avvio e interfaccia (ramo agy/4.3.11-b3-app)

Fonte completa: piani-agy-4.3.11/b3-segnalazioni.md (leggi solo le sezioni qui sotto). L'altro agy fa P (prestazioni), I (IA e registri) e L (LibreOffice) su agy/4.3.11-b3-prestazioni: tu NON toccare rt/pipeline, rt/services/recall*, rt/core/idempotency.py, rt/core/components.py, rt/core/onnx_stt.py.

Regole (valgono per tutto):
- Scrivi solo codice e test; niente verifiche visive, niente Playwright interattivo, niente avvio dell'app reale.
- Test e script NON devono mai toccare i dati reali: usa sempre RT_DATA_DIR, HOME e USERPROFILE temporanei e keyring nullo (PYTHON_KEYRING_BACKEND=keyring.backends.null.Keyring). Mai ~/.rt, ~/Library/Application Support/RT o il Portachiavi.
- Testi per l'utente in italiano semplice, senza termini interni (route, job, recall, provider).
- Ambiguità: scegli l'opzione indicata (via libera di Attilio alle opzioni consigliate).
- Alla fine: cd frontend && npm run typecheck && npm run lint && npx vitest run && npm run build && node scripts/check-bundle-size.mjs; poi python3 -m pytest -q -n auto (tutta la suite). Correggi ciò che fallisce. Un solo commit (o pochi) e git push sul tuo ramo.
- Un altro agy lavora in parallelo su un altro ramo con le altre sezioni: non toccare i file della sua parte se non serve.

Ordine: U1, U2, U3 (alta priorità), poi A1-A4, poi U4-U8.
Nota A: la b2 ha già una splash (rt/window.py open_splash_window, rt/desktop.py run_windows/_spawn_windows_server) ma su Windows la finestra compare a 14 s e --serve parte solo dopo la preparazione dei dati. Fai partire --serve e la splash per primi, davvero (misura con python -X importtime cosa si importa prima di webview.create_window e rimandalo).
Attenzione Windows (bug trovato in b2): ogni chiamata ctypes con strutture Win32 deve usare la dimensione e il layout esatti; preferisci API che non richiedono strutture.

## A. Avvio (W20) — misure b2 su PC pulito: 63 s dal «Fine» alla guidata; a caldo prima pagina 21 s

Sequenza b2: processo finestra 0 s → splash a 14 s (import prima della finestra) → dati preparati in 16,8 s (DB nuovo vuoto 12 s) → `--serve` lanciato solo a 32,5 s → API pronta +18,7 s → prima pagina 54 s → /settings 7,8 s e /components 8,1 s → guidata 62 s.

A1. **Splash nel primo secondo**: in `rt desktop` su Windows creare la finestra con la pagina statica locale PRIMA di importare il resto (oggi 14 s di import prima). Spostare gli import pesanti dopo `webview.create_window` o in un thread; misurare con `python -X importtime`.

A2. **Server in parallelo alla preparazione dei dati**: lanciare `--serve` come prima cosa (il piano b2 A2 non è stato fatto davvero: oggi parte dopo i dati). La preparazione dati (migrazioni, cartelle) la fa il server stesso, o la finestra in parallelo, con la splash che mostra la fase.

A3. **DB nuovo vuoto in 12 s**: capire perché (migrazioni applicate una per una con commit e fsync? Defender che scansiona ogni file creato?). Opzione consigliata: per un DB nuovo creare lo schema finale in una transazione unica e segnare tutte le migrazioni come applicate.

A4. **/settings e /components 8 s ciascuna** al primo caricamento mentre parte il worker: profilare; nessuna operazione costosa (scansione componenti, hash, chiamate di rete) nelle GET; /components con stato in cache.

## U. Interfaccia (W22, W24, W34, W38, W39, W41, W45, W28, W29)

U1. (W45, alta) **Nessuna finestra nativa modale** dai pulsanti di Avanzate o dal resto dell'app su Windows: «Copia token» oggi apre un MessageBox «Token copiato» che blocca tutta la finestra (e può finire dietro RT). Sostituire con conferma nell'interfaccia («Copiato ✓» sul pulsante per 2 s). Cercare in rt/window.py e rt/desktop.py ogni MessageBox/ctypes.windll.user32.MessageBoxW/create_confirmation_dialog usato fuori dall'uscita e sostituirli con risposte all'interfaccia.

U2. (W38, alta) «Esci da RT» (Avanzate e /system/quit) deve chiudere anche la finestra: oggi ferma server e worker ma la finestra resta viva senza server. Stessa sequenza dell'Esci del vassoio.

U3. (W22, alta) Guidata › Connessione: riservare da subito lo spazio della riga «verifica in corso / ✓ Chiave valida» (il pulsante non si deve spostare); «Continua» premuto durante la verifica la aspetta e poi salva, con «Verifico la chiave…» sul pulsante.

U4. (W24, W34) La finestra consuma ~2 core mentre mostra l'avanzamento di un lavoro: polling ≥ 2 s, niente animazioni CSS infinite su elementi grandi, registro dei lavori aggiornato solo se cambia, tutto in pausa quando la finestra è nascosta o ridotta a icona (document.visibilityState).

U5. (W39) «Apri nel browser» disattivato: scrivere accanto il perché («Serve l'accesso dalla rete: attivalo in …») con link all'impostazione.

U6. (W41) Diagnostica: oltre al file, un riassunto nella pagina («Tutto a posto» / «2 problemi: …»).

U7. (W28) Guidata › Modello: nel catalogo nessun modello ha recommended=true (gpt-6-luna recommended:false). Verificare che il modello consigliato della guidata sia segnato come tale nel catalogo e mostrato con l'etichetta «Consigliato».

U8. (W29) Stima dei costi «non disponibile» con modello a prezzo noto (0,10/0,50 $ per M): usare i prezzi del catalogo.
