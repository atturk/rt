# Piano agy 4.3.11b2 — avvio, riapertura, registri, menu Windows

Ramo: `agy/4.3.11-b2-avvio`.
Base: `claude/rt-4.3.11-beta` (f226a872: già dentro VC++/LibreOffice di W11/W17 e le PR #200 e #201).
Fonte completa: piani-agy-4.3.11/b2-segnalazioni.md (W1-W19 con misure e decisioni di Attilio).
Regole: solo codice + test automatici; test SEMPRE con RT_DATA_DIR/HOME/USERPROFILE finti e keyring null, mai ~/.rt,
Application Support/RT o il Portachiavi veri. Se un punto è ambiguo scegli l'opzione consigliata scritta qui
(Attilio ha dato via libera). Commit e push sul tuo ramo. Un altro agy lavora in parallelo sull'altro piano:
NON toccare i file elencati come suoi.

File dell'altro piano (non toccare): frontend/src/components/settings/* (tranne quanto serve ad A4), frontend/src/routes/lessons.tsx, LessonsView, wizard, components.py lato UI, materials.py, build_app.py, api jobs.

### Contratto tra i due piani (sezione «Avanzate», W14)
Il piano «avvio» (rt/window.py) espone in `DesktopApi` un solo metodo `azione_avanzata(nome: str) -> dict`
({"ok": bool, "messaggio"?: str}) che esegue le stesse funzioni oggi in `_menu` per questi nomi:
`apri_cartella_dati`, `mostra_registri`, `backup`, `esporta_tutto`, `importa`, `ripristina_pre_aggiornamento`,
`diagnostica`, `controlla_permessi`, `copia_token`, `rigenera_token`, `apri_nel_browser`, `esci`;
e `azioni_avanzate() -> list[str]` con i nomi disponibili su questo sistema (es. `controlla_permessi` solo dove esiste).
Il piano «interfaccia» costruisce la sezione Impostazioni «Avanzate» chiamando
`window.pywebview.api.azione_avanzata(nome)`; nel browser (senza pywebview) mostra solo le voci che funzionano via API.

## A. Avvio, riapertura, registri (W2, W3, W6, W7, W8, W9, W10, W15, W18, W4)

Misure (i7-6700K, SSD SATA): primo avvio 62 s (15 s senza log, API pronta in 25 s); a caldo 23-27 s, un solo core usato; dal background (dopo la X) 17-18 s.

A1. **Schermata di avvio (W2, W9)** stile app Adobe: icona RT grande, sotto la fase corrente («Preparo i dati…», «Avvio il motore…», «Apro l'interfaccia…»). Al primo avvio dopo installazione/aggiornamento: «La prima apertura richiede circa un minuto». Link «Dettagli» che mostra le fasi con i tempi (le righe ⏱ di desktop.log); Shift tenuto premuto all'avvio apre direttamente i dettagli. Se l'API non risponde entro ~90 s: dettagli aperti + messaggio + «Copia diagnostica». Deve comparire entro 1 s dal clic: crearla PRIMA degli import pesanti (rt/window.py, rt/desktop.py run_windows). Opzione consigliata: finestra pywebview creata subito con una pagina HTML statica locale (niente server), poi `load_url` della SPA quando l'API è pronta. Niente finestra bianca intermedia. Mac e Windows.

A2. **Avvio in parallelo (W3)**: `rt desktop` su Windows lancia il processo `--serve` come prima cosa, prima di importare webview e il resto (oggi passa ~8 s prima di lanciarlo). Rendere lazy gli import pesanti nel percorso di avvio dell'API (misurare con `python -X importtime -m rt ... desktop --serve` e spostare dentro le funzioni i moduli che non servono a rispondere a /api/v1/health e alla prima pagina). Obiettivo: pagina visibile < 10 s a caldo.

A3. **Riapertura istantanea (W10)**: oggi la X chiude il processo finestra; la riapertura avvia un nuovo `rt desktop --open` (~15 s di import), in più il server lancia un secondo `rt desktop` inutile (chiuso dopo 12 s) e il vecchio processo resta vivo 8 s. Opzione consigliata: con la X (close_action=background) NASCONDERE la finestra (window.hide) senza terminare il processo; `_activate_existing()` la rimostra. Il collegamento/menu Start: se c'è già un'istanza, le manda «mostra» e termina subito, PRIMA di importare webview (controllo leggero in cima a bin/rt o rt/desktop.py). Eliminare il secondo avvio dal server. Obiettivo < 2 s.

A4. **Pagina iniziale decisa prima del primo disegno (W7)**: oggi con setup_required la SPA mostra le Lezioni vuote e poi salta a /impostazioni/configurazione. Finché le impostazioni non sono caricate mostrare il caricamento (o tenere la schermata di A1), poi andare direttamente alla pagina giusta.

A5. **api.log vuoto (W6)**: in `run_windows` lo stdout di pythonw è rediretto su api.log ma Python lo bufferizza a blocchi: con poche righe il file resta a 0 byte. Passare `env={**os.environ, "PYTHONUNBUFFERED": "1"}` (o riconfigurare stdout line-buffered all'avvio di --serve) e lo stesso per il worker; il worker deve avere il suo worker.log con orari. Verificare anche che il server riavviato riapra api.log in append.

A6. **Log delle richieste (W18)**: riga in api.log per ogni richiesta API sopra 300 ms (metodo, percorso, ms). Profilare le pagine Studio e Ripasso: oggi navigando il server usa ~1 core; ridurre le chiamate ripetute o costose.

A7. **Download componenti nei log (W15)**: inizio, avanzamento al 25/50/75%, fine con durata, MB/s e «SHA256 verificato».

A8. **Icona fantasma nel vassoio (W8)**: in rt/tray_windows.py, all'uscita chiamare icon.stop() e attendere la fine del thread dell'icona (join con timeout) prima di terminare il processo.

A9. **Worker (W4)**: `worker_concurrency()` oggi 8 = core logici. Limitare a min(4, core fisici) per default, così un PC caldo non va al 100% su tutti i core.

A10. **from_layout «3.x» su installazione nuova (W5)**: rt/services/data_service.py:243 scrive from_layout="3.x" anche quando non c'era niente da migrare. Scrivere "new" se la vecchia cartella non esisteva o era vuota.


## D (parte backend). Niente barra dei menu su Windows
- Su Windows non passare `menu=` a webview.start (rt/window.py, `_menu`): niente «RT» e «Aiuto». Sul Mac il menu resta.
- Implementa `azione_avanzata` / `azioni_avanzate` in DesktopApi come da contratto, riusando le funzioni di `_menu` (_open_path, _maintenance, _export_collection, _import_collection, _restore_pre_update, _check_permissions, _copy_token, _regenerate_token, browser, quit_rt). Test unitari con finestra finta.

A11. **Nessuna console su Windows nei tuoi file**: in rt/window.py, rt/desktop.py, rt/tray_windows.py ogni subprocess su win32 usa CREATE_NO_WINDOW + stdin=DEVNULL (l'altro piano controlla il resto).
