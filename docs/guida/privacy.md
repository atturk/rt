# Privacy

RT è un programma che gira sul tuo computer. Non ha un account, non ha un server del progetto e non raccoglie statistiche d'uso. Questa pagina spiega quali dati restano sul computer e quali escono, e verso chi.

## Cosa resta sul tuo computer

- Lezioni, audio, trascrizioni, testi rielaborati, segnalazioni della Verifica, domande, evidenziazioni e stato di studio.
- Il database di RT e i backup, compresi quelli leggeri fatti prima degli aggiornamenti.
- Le chiavi dei fornitori di modelli, il token di RT e la chiave per gli agenti. Stanno nell'archivio dei segreti di RT, non nel database delle lezioni, e non vengono mai mandate al progetto.
- I registri (log), nella cartella dati di RT. Li vedi solo tu, e li condividi solo se decidi di mandarli.

## Cosa esce dal computer, e solo quando serve

RT si collega a servizi esterni solo per quello che chiedi tu:

- **Il fornitore di modelli che scegli** (per esempio OpenRouter, OpenAI, Google), con la tua chiave. Riceve i testi da elaborare: trascrizione, appunti, testo delle slide e dei materiali, le tue domande nella Chat dello Studio. Cosa ne fa lo decidono le sue condizioni: leggile prima di scegliere.
- **La trascrizione online**, solo se la scegli al posto di quella sul computer. In quel caso il fornitore riceve l'audio.
- **La ricerca di immagini**, solo se la attivi per arricchire le lezioni. Riceve le parole cercate.
- **Telegram**, solo se attivi il ripasso via Telegram. Riceve le domande e le tue risposte.
- **GitHub**, per controllare e scaricare gli aggiornamenti e la guida pubblica. GitHub vede l'indirizzo IP, come per ogni download.
- **Il modulo di segnalazione (Tally)**, solo se apri **Impostazioni → Bug e feedback** e invii il modulo. Vedi [Segnalazioni di bug e idee](#segnalazioni-di-bug-e-idee).
- **I server dei componenti**, quando li installi (per esempio il motore di trascrizione di RT, il browser per l'arricchimento o il convertitore delle presentazioni LibreOffice).
- **Telegram, Discord o Ko-fi**, solo se apri uno di quei collegamenti da **Impostazioni → Supporta RT**: si apre il browser su quei siti e RT non manda dati.

## iPhone e agenti

- L'accesso da iPhone usa un QR con un link che entra una sola volta e vale 5 minuti: mostralo solo a dispositivi tuoi.
- L'API di sola lettura per gli agenti risponde solo sul computer stesso (127.0.0.1) e non può modificare niente. Un agente che la usa vede le tue lezioni: dagliela solo se ti fidi dell'agente e del fornitore di modelli che usa.

## File che condividi

I file `.rt` (lezioni), `.rtdb` (collezione) e `.rtcal` (orario) contengono i tuoi dati. La collezione esportata con «Esporta tutto» non contiene le chiavi. Condividili come condivideresti i tuoi appunti.

## Segnalazioni di bug e idee

Da **Impostazioni → Bug e feedback** puoi mandare una segnalazione allo sviluppatore di RT. Niente parte da solo: sei tu ad aprire il modulo, a decidere cosa scrivere e quali file allegare, e a premere Invia.

**Il modulo.** È ospitato da [Tally](https://tally.so/help/gdpr), un servizio con sede in Belgio che conserva i dati in Europa. Quando RT lo apre, l'indirizzo contiene già solo queste informazioni tecniche: versione e build di RT, sistema operativo (per esempio «macOS 15.2 arm64») e canale di aggiornamento. Tutto il resto (titolo, descrizione, screenshot, file, email facoltativa) lo scrivi o lo alleghi tu. Tally, come ogni sito, vede l'indirizzo IP di chi apre il modulo.

**Il file `.zip`.** Lo crea **Salva il file** e resta sul tuo computer finché non lo alleghi. Contiene un solo file di testo, `registri.txt`, con i registri delle ultime ore e un riepilogo del sistema: versione, componenti installati, motore di trascrizione, nomi delle connessioni e modelli scelti per ogni fase. Prima di scriverlo RT:
- toglie chiavi API, token e codici di accesso;
- sostituisce il percorso della tua cartella utente con `~`, il tuo nome utente con «utente» e il nome del computer con «computer»;
- sostituisce titoli e cartelle delle lezioni con «lezione-N», le materie con «materia-N» e i docenti con «docente-N»;
- toglie indirizzi email e indirizzi IP (tranne quello locale 127.0.0.1).

Non contiene mai audio, immagini, PDF, testi delle lezioni o il database.

**Cosa può restare.** L'anonimizzazione cerca nomi che RT conosce: se un registro riporta il nome di un file che hai importato (per esempio una slide) o un messaggio di errore che cita un pezzo di testo, quello resta. Se vuoi, prima di allegarlo apri lo `.zip` e leggi `registri.txt`: è testo semplice.

**Le immagini che alleghi.** Gli screenshot partono così come sono: controlla che non mostrino dati che non vuoi condividere.

## Cancellare i dati

Per togliere tutto basta disinstallare RT e cancellare la cartella dati (Impostazioni → Avanzate → «Apri cartella dati»). Le chiavi si revocano anche dal sito di ogni fornitore.

## Riconoscimenti

La trascrizione usa [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) di NVIDIA (licenza [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)), adattato da RT (quantizzazione int8). Su Mac usa [macparakeet](https://github.com/moona3k/macparakeet) (GPL-3.0) e [FluidAudio](https://github.com/FluidInference/FluidAudio). NVIDIA non è affiliata a RT e non approva questo prodotto.

## Contatti

Domande o segnalazioni sulla privacy: usa **Impostazioni → Bug e feedback** oppure apri una issue su GitHub nel repository di RT.

*This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.*
