# Piano agy 4.3.12 — «Copia log» e «Copia registri», secondo giro (dopo la prova reale sulla b3)

Ramo: `agy/4.3.12-copia-log-2` (base: `claude/rt-4.3.12-beta` b78cf4f = 4.3.12b3).
Regole: solo codice + test automatici (pytest/vitest); test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti, mai ~/.rt
o Application Support/RT veri. Nessuna verifica visiva/Playwright: la fa Claude in review. Se un punto è ambiguo
scegli l'opzione scritta qui. Commit e push sul tuo ramo. Testi in italiano.

Contesto: Attilio ha incollato l'output reale dei due pulsanti. Si leggono, ma: i registri senza orari (bot.log,
menubar.log) finiscono nel ripiego «ultime 200 righe» e mostrano crash vecchi di giorni come se fossero attuali; c'è
molto rumore (barre di avanzamento, righe identiche ripetute, polling ogni 2 s); nel log della lezione
pipeline_version.json è una riga da 52 KB con la copia intera della scaletta, gli orari dei job sono in UTC mentre
worker.log è in ora locale, gli eventi dei job sono solo «Colloco le immagini 97/106…».

File principali: `rt/services/debug_bundle.py`, `tests/test_debug_bundle.py`, `rt/core/onnx_stt.py`
(`DownloadLogTracker`), `rt/core/components.py`, `rt/core/log_stamp.py`, `rt/menubar.py`, `rt/services/service_manager.py`.

## A. «Copia registri» (`logs_debug_text`)

1. **Registri senza orari.** Un file è «senza orari» se nessuna delle righe lette ha la data in testa.
   - Se il file NON è stato modificato nella finestra (mtime < ora − hours): nessuna riga, solo l'intestazione
     `=== bot.log (non modificato dal 28/11 14:05, nessuna riga) ===` (data/ora locale `%d/%m %H:%M`).
   - Se è stato modificato nella finestra: ultime 200 righe come oggi, intestazione
     `=== menubar.log (200 di 46588, senza orari: ultime 200 righe, file modificato alle 11:20) ===`.
   - Vale anche per i file con orari che nella finestra non hanno righe: se mtime è fuori finestra → nessuna riga
     (`non modificato dal …`); se è dentro → ultime 200 righe come oggi.
2. **Rumore.** Prima del tetto di 1 MB e prima del mascheramento:
   - togli le righe-barra di avanzamento: regex `^\s*\|[■\s�]*\|\s*\d+% of ` (righe di Playwright in
     browser-install.log);
   - raggruppa le righe CONSECUTIVE uguali: confrontale dopo aver tolto l'orario iniziale e la porta del client
     (`127.0.0.1:51114` → `127.0.0.1`); tieni la prima riga e, se ce ne sono altre, sostituiscile con una sola riga
     `    … (ripetuta altre N volte, fino alle HH:MM:SS)` (orario dell'ultima, se c'è).
   - in api.log raggruppa anche le richieste GET riuscite (stato 2xx/304) allo stesso percorso (senza query) che si
     susseguono separate solo da altre GET riuscite di polling: percorsi `/api/v1/components`, `/api/v1/jobs`,
     `/api/v1/workers`, `/api/v1/events`, `/api/v1/system/update`, `/api/v1/preferences`, `/api/v1/settings`. Regola
     semplice: dentro una sequenza di righe consecutive che sono tutte GET 2xx/304 a questi percorsi, tieni la prima
     riga per percorso e aggiungi in fondo alla sequenza `    … polling: GET /api/v1/components ×49, GET
     /api/v1/preferences ×21 (11:36:48–11:37:00)`. Le altre righe (POST/PUT, errori, WARNING, righe [componenti])
     interrompono la sequenza e restano dove sono.
3. **Riepilogo in cima.** Subito dopo l'intestazione RT, sezione `=== In breve ===` (prima dei file), costruita sulle
   righe tenute (dopo il punto 1, prima del tetto):
   - richieste lente: una riga per percorso (senza query, con l'id numerico sostituito da `{id}`):
     `Richieste lente: GET /api/v1/lessons ×7 (max 11794 ms alle 11:21:08), GET /api/v1/jobs ×9 (max 632 ms) …`
     (le righe `WARNING:  Richiesta lenta <METODO> <percorso>: <ms> ms`), ordinate per max decrescente, max 8 percorsi;
   - errori: righe con `ERROR`, `CRITICAL`, `🔴`, `❌`, `Exception`, `non riuscit`, `fallit`, `interrott` (case
     insensitive), e per ogni `Traceback (most recent call last):` l'ULTIMA riga del traceback (la riga dell'eccezione),
     formato `[api.log 11:20:55] <riga senza orario>`; righe uguali raggruppate (`×N`, primo e ultimo orario);
     al massimo 30 voci, le più recenti;
   - avvisi: righe con `WARNING` (esclusi «Richiesta lenta»), `🟡`, `⚠️`, stesso formato, al massimo 20;
   - se non c'è nulla: `Nessun errore o avviso nelle ultime 12 ore.`
   - una riga per i download componenti trovati (`[componenti] Download X avviato` senza un `completato` o
     `interrotto` successivo per lo stesso X): `Download LibreOffice avviato alle 23:39:46 senza esito registrato`.
   La sezione «In breve» non viene mai tagliata dal tetto di 1 MB (è piccola per costruzione: max ~60 righe da 300 car.).
4. Il resto (finestra 12 h, tetto 1 MB, taglio dal file più grande, mascheramento) resta com'è.

## B. «Copia log» della lezione (`lesson_debug_text`)

5. **pipeline_version.json**: non stampare il contenuto. Al suo posto una riga
   `pipeline_version.json: <N> file salvati (draft.json 51 KB, outline.json 12 KB, …)` con i nomi delle chiavi di
   `files` e la lunghezza in KB; se nel JSON ci sono campi diversi da `files` (versione, data) stampali (solo valori
   scalari).
6. **Ora locale ovunque**: `_format_dt` converte in ora locale (le datetime del DB senza tzinfo sono UTC) e stampa
   `2026-12-02 18:16:04` senza «Z», come worker.log. Aggiungi nell'intestazione RT la riga `Fuso orario: Europe/Rome
   (UTC+01:00)` (da `datetime.now().astimezone()`; usa il nome se disponibile, altrimenti solo l'offset). Valgono anche
   per «Copia registri» (intestazione comune `rt_header`).
7. **Eventi dei job**: per ogni job tieni tutti gli eventi che NON sono `phase_progress` (job_queued, job_started,
   phase_started, phase_completed, errori, job_finished, …) fino a 15, più solo l'ULTIMO `phase_progress`. Ordine
   cronologico.
8. **Lavorazioni**: oltre ai job con `lesson_path` uguale, includi i job con `lesson_path` NULL il cui `payload` o
   `result` (JSON serializzato) contiene il nome della cartella della lezione o `"lesson_id": <id>`, creati nelle 48 ore
   prima della creazione della lezione (`Lesson.created_at` se c'è, altrimenti nessun filtro di data). Limite totale
   30 come oggi. (Serve per i job partiti dall'audio prima che la lezione esistesse.)
9. **Fonti attuali**: nella sezione «Avvisi e tempi», prima di prepare_timing.json, una riga per ogni fonte attuale
   della lezione (stessa fonte di dati del pannello Fonti: nome file, ruolo, pagine se c'è) con titolo
   `--- fonti attuali ---`, e dopo prepare_timing.json la nota
   `(prepare_timing.json è scritto alla prima elaborazione: se le fonti sono cambiate dopo, può citare file vecchi)`.
10. **Ordine di llm_debug.log**: prima le righe di tutti i job tranne `image_unit_judge`, poi un sottotitolo
    `--- classificatore immagini (image_unit_judge) ---` con quelle righe. Dentro ogni gruppo ordine originale.
    La riduzione a 2 MB (punto a/b esistenti) parte dalle righe image_unit_judge success più vecchie, poi dalle altre.
11. In cima al testo della lezione, subito dopo la sezione «Lezione», una sezione `=== In breve ===` con: numero di
    chiamate IA per job e per esito (`rewrite: 19 ok · outline: 2 ok · image_unit_judge: 115 ok`), le chiamate con
    esito diverso da success (job, unità, modello, `error_message` troncato a 300 car.), i job non `succeeded` con il
    loro errore. Se non c'è nessun problema: `Nessun errore registrato.`

## C. Registri di RT (fonte del rumore)

12. **menubar.log con orari**: in `rt/menubar.py` `run_menubar` (o nel comando `menubar` di cli.py) chiama
    `rt.core.log_stamp.stamp_std_streams()` all'avvio, come fanno api e worker. Cerca se esiste ancora un servizio/
    processo che scrive `bot.log`: se sì, stessa cosa; se no non fare nulla (il punto 1 lo gestisce).
13. **Download interrotti**: `DownloadLogTracker` riceve `fail(reason: str)` che scrive
    `[componenti] Download <label> interrotto al <pct>% (<done>/<tot> MB): <reason>`. Nei 4 punti che lo usano
    (`rt/core/components.py` macparakeet/browser/LibreOffice, `rt/core/onnx_stt.py` modello) chiama `fail` in un
    `except BaseException` attorno al download (annullamento → reason «annullato», chiusura di RT/KeyboardInterrupt →
    «RT chiuso», altre eccezioni → `str(exc)[:200]`) e poi rilancia. Se il processo viene ucciso non si può scrivere
    nulla: per questo il riepilogo del punto 3 segnala gli «avviati senza esito».
14. **Rotazione dei registri**: funzione `rotate_logs(logs_dir, max_bytes=10 MB, keep=1)` in `rt/core/log_stamp.py`:
    per ogni `*.log` nella cartella più grande di max_bytes, rinomina in `<nome>.1` (sovrascrivendo il vecchio .1).
    Chiamala (a) in `service_manager` prima di (ri)avviare i servizi (`install`/`restart`, quando i processi sono
    fermi) e (b) all'avvio di desktop.py prima di aprire desktop.log. launchd riapre il file a ogni avvio del
    servizio, quindi rinominarlo a servizi fermi è sicuro. Su Windows se il file è in uso (`PermissionError`) salta.
    «Copia registri» ignora i file `.1`.

## D. Test

- test_debug_bundle.py: file senza orari vecchio → solo intestazione «non modificato dal»; recente → 200 righe;
  barre di avanzamento tolte; righe consecutive uguali raggruppate (anche con porte diverse); polling raggruppato e
  POST in mezzo preservato; «In breve» con richieste lente aggregate (max e conteggio), ultima riga di un traceback,
  download senza esito; lezione: pipeline_version.json riassunto (nessuna riga > 1000 caratteri nella sezione
  Lezione), orari locali senza «Z», solo l'ultimo phase_progress, job con lesson_path NULL agganciato tramite payload,
  image_unit_judge in fondo, «In breve» della lezione con una chiamata error.
- test per `DownloadLogTracker.fail` e per `rotate_logs` (file > soglia rinominato, .1 sovrascritto, file piccolo
  intatto).
- I test esistenti di debug_bundle e collect_diagnostic_text restano verdi.
