<div align="center">

<img src="docs/sito/img/icona.svg" width="88" alt="Icona di RT">

<h1>RT</h1>

<p><b>Trasforma la registrazione di una lezione universitaria in un testo ordinato,<br>verificato sulle slide del docente e pronto da ripassare.</b></p>

<p>
  <a href="https://atturk.github.io/rt/">Sito</a>
  &nbsp;·&nbsp;
  <a href="https://atturk.github.io/rt/#scarica">Scarica</a>
  &nbsp;·&nbsp;
  <a href="https://atturk.github.io/rt/guida/">Guida</a>
  &nbsp;·&nbsp;
  <a href="https://tally.so/r/OQAMpk">Bug e idee</a>
  &nbsp;·&nbsp;
  <a href="https://t.me/+6isfKTAFLc9jMGI0">Telegram</a>
  &nbsp;·&nbsp;
  <a href="https://discord.gg/caqnzNyXnE">Discord</a>
</p>

<p>
  <a href="https://github.com/atturk/rt/releases/latest"><img src="https://img.shields.io/github/v/release/atturk/rt?label=versione&color=155f52" alt="Ultima versione"></a>
  <a href="https://github.com/atturk/rt/releases"><img src="https://img.shields.io/github/downloads/atturk/rt/total?label=download&color=155f52" alt="Download"></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-155f52" alt="macOS e Windows">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licenza-AGPL--3.0-155f52" alt="Licenza AGPL-3.0"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/lezione-scuro.webp">
  <img src="docs/readme/lezione-chiaro.webp" width="100%" alt="La lezione d'esempio aperta in RT: titolo, unità numerate con il minuto dell'audio e testo rielaborato">
</picture>

</div>

<br>

RT è un'app per Mac e Windows. Trascrive sul computer la registrazione della lezione, poi un modello di IA scelto da te la riscrive in unità ordinate, la confronta con slide e dispense e segnala gli errori. Ogni unità rimanda al punto esatto dell'audio. Sulla lezione pronta puoi studiare, evidenziare, fare domande e ripassare con quiz e domande aperte corrette dall'IA.

Gratis e open source. Nessun account e nessun abbonamento: paghi solo il fornitore di IA, con la tua chiave.

> **In English.** RT turns a recorded university lecture into clean, structured study notes, checked against the professor's slides, with quizzes and open questions for review. Transcription runs locally; rewriting uses the AI provider you choose, with your own key. Desktop app for macOS (Apple silicon) and Windows. The interface and the guide are in Italian only.

## Cosa fa

- **Rielabora**: toglie ripetizioni, pause e digressioni e divide la lezione in unità con un titolo e il minuto dell'audio.
- **Verifica**: un revisore separato rilegge il testo, lo confronta con slide e dispense e propone correzioni motivate. Decidi tu se accettarle.
- **Arricchisce**: divide PDF e presentazioni in pagine e mette slide e foto della lavagna nell'unità giusta.
- **Studio**: una unità alla volta, evidenziazioni, chat sui passaggi poco chiari, modalità zen e lettura veloce.
- **Ripasso**: quiz, domande mirate e domande vaste con domanda di approfondimento. Puoi creare tipi di domanda tuoi (esercizi, casi clinici…).
- **Calendario**: l'orario delle lezioni. Ogni lezione caricata si aggancia alla sua ora e vedi subito quelle che mancano.

Le funzioni una per una sono nel [sito](https://atturk.github.io/rt/) e nella [guida](https://atturk.github.io/rt/guida/).

## Installazione

| Sistema | Requisiti | File nella [release](https://github.com/atturk/rt/releases/latest) |
| --- | --- | --- |
| macOS | Chip Apple (M1 o successivi), macOS 14 Sonoma o più recente | `RT-<versione>-macos-arm64.dmg` |
| Windows | Windows a 64 bit | `RT-<versione>-windows-x64-setup.exe` |

- **Mac**: l'app non ha un ID sviluppatore Apple. Al primo avvio si apre da **Impostazioni di Sistema › Privacy e sicurezza › Apri comunque**.
- **Windows**: se compare «PC protetto da Windows», premi **Ulteriori informazioni › Esegui comunque**.
- Al primo avvio RT scarica i componenti che gli servono: motore di trascrizione, browser per i PDF, convertitore delle presentazioni. Circa 1 GB sul Mac e 1,4 GB su Windows.
- Gli aggiornamenti arrivano dall'app, da **Impostazioni**. C'è anche un canale beta.

Passo per passo, con gli avvisi di sistema: [Installazione](https://atturk.github.io/rt/guida/installazione/).

## Come lavora una lezione

| Fase | Cosa fa | Dove gira |
| --- | --- | --- |
| Trascrizione | Unisce gli audio e li trascrive, con il tempo di ogni parola. Legge slide, PDF e foto | Sul computer |
| Preparazione | Divide la trascrizione in segmenti con il tempo dell'audio | Sul computer |
| Scaletta | Raggruppa i segmenti in unità con un titolo | Fornitore di IA |
| Rielaborazione | Scrive il testo di ogni unità dalla trascrizione e dai materiali | Fornitore di IA |
| Verifica *(facoltativa)* | Cerca errori nel testo e li confronta con i materiali | Fornitore di IA |
| Arricchimento *(facoltativo)* | Propone visualizzazioni e immagini | Fornitore di IA |
| Documento | Monta il documento finale con le immagini dei materiali | Sul computer |

Il modello si sceglie fase per fase. Con **Solo trascrizione** RT si ferma dopo il primo passo e non usa l'IA. Le unità già fatte restano salvate: se una fase si interrompe, **Riprova** rifà solo quelle mancanti.

**Formati.** Audio: m4a, mp3, wav, aac, flac, ogg, m4b, wma. Materiali: pdf, pptx, docx, txt, md, png, jpg, heic. Esportazione: Markdown, PDF e file `.rt`.

Dettagli in [Come RT lavora una lezione](https://atturk.github.io/rt/guida/come-funziona/).

## Dati, privacy e costi

Lezioni, audio, testi e database restano sul computer, in `~/Library/Application Support/RT` sul Mac e in `%LOCALAPPDATA%\RT` su Windows. RT non ha un server del progetto e non raccoglie statistiche d'uso.

| Chi | Cosa riceve | Quando |
| --- | --- | --- |
| Il fornitore di IA che scegli | Testi della trascrizione e dei materiali, immagini da descrivere, le tue domande nello Studio | A ogni fase che usa l'IA |
| GitHub | La richiesta degli aggiornamenti | Quando RT li controlla o li scarica |
| Server dei componenti (GitHub, Playwright, LibreOffice) | La richiesta di download | Quando RT scarica un componente |
| Telegram | Gli avvisi con il titolo della lezione | Solo se colleghi il bot |
| Tally | Quello che scrivi nel modulo, con versione di RT e sistema | Solo se invii una segnalazione |

**Fornitori supportati**: OpenRouter, Google AI Studio, DeepSeek e qualsiasi servizio compatibile con le API di OpenAI, anche un server sul tuo computer. Le chiavi sono cifrate; la chiave che le decifra sta nel portachiavi del Mac o nel gestore delle credenziali di Windows.

**Costo**: la trascrizione è gratis. In un semestre misurato (81 lezioni, 104 ore di audio) l'IA è costata 4,26 $ in tutto, circa 0,04 $ per ora di audio. Il costo dipende dai modelli che scegli; RT lo mostra per ogni lezione.

Tutto il dettaglio: [Privacy](https://atturk.github.io/rt/guida/privacy/) e [Chiavi e costi](https://atturk.github.io/rt/guida/chiavi-e-costi/).

## Sviluppo

| Parte | Tecnologia |
| --- | --- |
| Motore e API | Python 3.11+, FastAPI, SQLAlchemy con Alembic, SQLite |
| Interfaccia | React 19, TypeScript, Vite, Tailwind CSS |
| App desktop | pywebview; Python autonomo incluso nell'installer (`.dmg` e Inno Setup) |
| Trascrizione | macparakeet sul Mac, Parakeet ONNX su Windows |
| PDF e catture | Playwright con Chromium |

```text
rt/          motore: pipeline, API (rt/api), servizi, provider di IA (rt/llm), database (rt/db)
frontend/    interfaccia web (React); e2e/ contiene i test Playwright
tests/       test Python (pytest)
packaging/   icone e file per gli installer macOS e Windows
scripts/     sviluppo, build, smoke test
docs/        documentazione tecnica, guida (docs/guida) e sito (docs/sito)
```

**Avvio in sviluppo** (bash, Python 3.11+ e Node 22):

```bash
scripts/dev.sh
```

Crea l'ambiente in `.venv-dev`, avvia API e worker finto su `:8766` con dati di prova in `~/.rt-dev` e l'interfaccia con ricarica a caldo su `:5173`. Non tocca i dati veri e non chiama modelli a pagamento.

**Test**

```bash
python -m pytest tests/ -q -n auto                 # backend
cd frontend && npm run lint && npm run typecheck   # interfaccia
npm test                                           # vitest
npm run build && npx playwright test               # end-to-end
```

**Installer**: `cd frontend && npm run build`, poi `python scripts/build_app.py` sul sistema di destinazione. Le release passano da [`release.yml`](.github/workflows/release.yml).

Altro, elencato in [`docs/`](docs/README.md): [`docs/API.md`](docs/API.md) e [`docs/openapi.json`](docs/openapi.json) per l'API, [`docs/CONFIGURATION_REFERENCE.md`](docs/CONFIGURATION_REFERENCE.md) per la configurazione, [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) per test e manutenzione. Gli agenti sul tuo computer possono leggere le lezioni con l'[API di sola lettura](https://atturk.github.io/rt/guida/altri-dispositivi/).

## Segnalazioni e contributi

- **Bug e idee**: dall'app, **Impostazioni › Bug e feedback**, che può allegare i registri con i dati personali tolti. Oppure il [modulo](https://tally.so/r/OQAMpk) o una [issue](https://github.com/atturk/rt/issues).
- **Domande**: il gruppo [Telegram](https://t.me/+6isfKTAFLc9jMGI0) o il server [Discord](https://discord.gg/caqnzNyXnE).
- **Codice**: le pull request vanno sul branch beta in corso, con le loro righe nel [CHANGELOG](CHANGELOG.md). Dettagli in [CONTRIBUTING.md](CONTRIBUTING.md).
- **Vulnerabilità**: in privato, come spiega [SECURITY.md](SECURITY.md).

## Firma del codice (Code signing policy)

Gli installer per Windows sono firmati gratuitamente, a partire dalla prima release dopo l’approvazione di SignPath: *Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).*

- **Chi firma:** solo gli installer prodotti dal workflow `release.yml` di questo repository, a partire dal codice in `main`, vengono inviati alla firma.
- **Ruoli:** autore, revisore e approvatore delle release è [@atturk](https://github.com/atturk). Ogni firma va approvata a mano.
- **App per Mac:** non è firmata con un ID sviluppatore Apple. Al primo avvio si apre da Impostazioni di Sistema › Privacy e sicurezza › «Apri comunque».

*This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.*

## Licenza

Copyright (C) 2026 atturk

RT è software libero: puoi ridistribuirlo e/o modificarlo secondo i termini della [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). Se modifichi RT e lo offri ad altri come servizio in rete, devi rendere disponibile il codice sorgente delle tue modifiche alle stesse condizioni.

Il nome e il logo di RT non sono coperti dalla licenza del codice. Per usi non compatibili con la AGPL (per esempio integrare RT in un prodotto closed source) puoi chiedere una licenza commerciale scrivendo a [@atturk](https://github.com/atturk).
