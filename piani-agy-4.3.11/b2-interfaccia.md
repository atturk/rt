# Piano agy 4.3.11b2 — componenti, guidata, errori dei lavori, sezione Avanzate

Ramo: `agy/4.3.11-b2-interfaccia`.
Base: `claude/rt-4.3.11-beta` (f226a872: già dentro VC++/LibreOffice di W11/W17 e le PR #200 e #201).
Fonte completa: piani-agy-4.3.11/b2-segnalazioni.md (W1-W19 con misure e decisioni di Attilio).
Regole: solo codice + test automatici; test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti e keyring null, mai ~/.rt,
Application Support/RT o il Portachiavi veri. Se un punto è ambiguo scegli l'opzione consigliata scritta qui
(Attilio ha dato via libera). Commit e push sul tuo ramo. Un altro agy lavora in parallelo sull'altro piano:
NON toccare i file elencati come suoi.

File dell'altro piano (non toccare): rt/window.py, rt/desktop.py, rt/tray_windows.py, bin/rt, rt/services/data_service.py, worker concurrency, logging di api/worker.

### Contratto tra i due piani (sezione «Avanzate», W14)
Il piano «avvio» (rt/window.py) espone in `DesktopApi` un solo metodo `azione_avanzata(nome: str) -> dict`
({"ok": bool, "messaggio"?: str}) che esegue le stesse funzioni oggi in `_menu` per questi nomi:
`apri_cartella_dati`, `mostra_registri`, `backup`, `esporta_tutto`, `importa`, `ripristina_pre_aggiornamento`,
`diagnostica`, `controlla_permessi`, `copia_token`, `rigenera_token`, `apri_nel_browser`, `esci`;
e `azioni_avanzate() -> list[str]` con i nomi disponibili su questo sistema (es. `controlla_permessi` solo dove esiste).
Il piano «interfaccia» costruisce la sezione Impostazioni «Avanzate» chiamando
`window.pywebview.api.azione_avanzata(nome)`; nel browser (senza pywebview) mostra solo le voci che funzionano via API.

## B. Componenti e configurazione guidata (W11 resto, W12, W13, W17 resto)

B1. **Guidata (W12)**: il download del motore di trascrizione parte già al passo 1 (oggi WizardTranscriptionCard compare solo ai passi 2-3, frontend/src/components/settings/wizard.tsx). Barra di avanzamento visibile in tutti i passi; «Usa un altro motore» resta come link piccolo. LibreOffice e browser nella guidata come «facoltativi» con pulsante Scarica, mai obbligatori. «Pronto» segnala se la trascrizione non è disponibile.

B2. **Presentazioni (W13)**: unire le card «Convertitore delle presentazioni» e «Presentazioni» in una sola «Convertitore delle presentazioni». Descrizione: «Serve per convertire le presentazioni PowerPoint (.pptx) in PDF, così RT vede le slide come immagini. Senza convertitore RT legge solo il testo.» Stato a destra: «In uso: PowerPoint» / «In uso: LibreOffice» / «Non scaricato» + Scarica. Togliere il link al sito esterno di LibreOffice. Aggiornare components.test.tsx.

B3. **LibreOffice dopo un errore (W17)**: se la verifica fallisce non cancellare subito l'estrazione e non riscaricare; messaggio in italiano («Non sono riuscito a preparare il convertitore delle presentazioni.» + Riprova/Dettagli), dettaglio tecnico solo nel log. Riprova riusa il .msi.part già scaricato.

B4. **Nessuna console su Windows** (esclusi i file dell'altro piano: rt/window.py, rt/desktop.py, rt/tray_windows.py, li controlla lui): rivedere TUTTI i subprocess avviati su Windows (soffice --headless --convert-to in rt/core/materials.py, ffmpeg/ffprobe, taskkill, clip, route, msiexec): CREATE_NO_WINDOW + stdin=DEVNULL; per soffice nelle conversioni usare `--headless --norestore --nologo` e verificare che non apra console. Test unitario che controlla che ogni Popen/run su win32 passi CREATE_NO_WINDOW.

B5. **Build Windows (W11)**: dopo la PR #210, aggiungere in scripts/build_app.py un controllo delle dipendenze DLL: per ogni .pyd/.dll del pacchetto, leggere gli import PE (modulo `pefile` solo in build) e far fallire la build se una DLL non è nel pacchetto né tra le DLL di sistema sempre presenti (KnownDLLs/api-ms-win-*).

## C. Errori dei lavori e lezione di esempio (W16, W19)

C1. **Avviso di lavoro fallito (W19)** — rischio perdita dati: oggi in frontend/src/routes/lessons.tsx:402 il job fallito più recente diventa «lezione fallita» qualunque sia il tipo, con banner «Riprova» + «Elimina» (che cancella TUTTA la lezione), e nell'elenco (lessons.tsx:170, LessonsView.tsx:289) pallino rosso + testo lungo.
- Lezione fallita solo se è fallita la pipeline principale (creazione/trascrizione/scaletta/rielaborazione) e la lezione non ha contenuto. Solo in quel caso «Elimina lezione» (con il nome esplicito).
- Job secondari falliti (recall/domande, verifica, immagini, arricchimento, esportazioni): errore nel loro pannello o come avviso piccolo, non come lezione fallita.
- Nuovo endpoint `POST /jobs/{id}/dismiss` (stato o flag «archiviato» per job failed) + pulsante «Chiudi» su ogni avviso di job fallito; l'avviso sparisce anche dall'elenco; il job resta nella cronologia.
- Nell'elenco: indicatore piccolo «⚠ errore» al posto del testo lungo.
- Controllo generale: ogni avviso/errore/attesa ha un'uscita non distruttiva (Chiudi/Annulla).

C2. **IA non configurata (W16)**: prima di creare un job che usa un modello, l'API controlla che la route sia configurata; se manca risponde 409 `model_not_configured` e la UI mostra «Per generare nuove domande serve un servizio di IA» con «Configura» (apre la guidata) e «Annulla». Vale per tutte le azioni IA (domande, verifica, rielaborazione, arricchimento…).

C3. **Messaggi d'errore del modello**: niente «il modello ?», niente «(error)», niente termini interni (route, job, recall, provider). Testo con causa e rimedio; il dettaglio tecnico in «Dettagli» e nel log. Per route mancante il pulsante è «Configura», non «Riprova». Estendere human_error (la PR #200 lo fa per le fasi principali).

C4. **Lezione di esempio**: deve funzionare tutta senza configurazione e offline: domande di ripasso, quiz e risposte già pronte nel pacchetto dell'esempio (ne ha già 5, verificare che Studio e Ripasso funzionino senza IA). Generare domande NUOVE sull'esempio segue C2.

## D. Niente barra dei menu su Windows, sezione «Avanzate» (W14) — decisione di Attilio

- (Il menu nativo su Windows lo toglie l'altro piano.)
- Nuova sezione Impostazioni «Avanzate» in fondo a SETTINGS_SECTIONS (frontend/src/lib/settings.ts), visibile su Windows E Mac, con pulsanti veri nello stile delle altre sezioni, raggruppati:
  - Dati: Apri cartella dati, Backup, Esporta tutto, Importa, Ripristina dati prima di un aggiornamento (se Backup/Importa esistono già altrove nelle Impostazioni, non duplicarli: link).
  - Assistenza: Diagnostica, Mostra registri, Controlla permessi.
  - Accesso: Copia token, Rigenera token, Apri nel browser.
  - In fondo: Esci da RT (secondario).
  Le funzioni si chiamano con `window.pywebview.api.azione_avanzata(nome)` (vedi contratto; la parte Python la fa l'altro piano, tu scrivi solo il frontend e i test con pywebview finto). Nel browser (non app) mostrare solo quelle che funzionano via API.
- Si tolgono senza sostituto: Informazioni su RT e Controlla aggiornamenti (già in «Info e aggiornamenti»), zoom (restano Ctrl+più/meno/0), Ricarica (F5/Ctrl+R), menu Aiuto (la guida è già nelle Impostazioni).
- Aggiornare guida (docs/guida) e messaggi che dicono «menu RT → Mostra registri / Apri cartella dati / Controlla permessi» (anche l'errore del microfono) in «Impostazioni → Avanzate → …» su Windows.

