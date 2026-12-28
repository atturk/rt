# Dettagli

Fonti, dati e lavorazioni di una lezione. Lo apri con l'icona **Dettagli** in alto a destra nella [pagina della lezione](/guida/lezione).

## Fonti

Le fonti sono i file da cui RT ha fatto la lezione: registrazioni, appunti e materiali.

Con **+** aggiungi:

| Voce | Cosa carichi |
| --- | --- |
| **Parte di registrazione** | Audio mp3, m4a, wav, ogg, aac o flac |
| **Appunti** | Testo che incolli o scrivi |
| **Materiali (PDF, slide, foto)** | PDF, PNG, JPG, HEIC, PPTX, DOCX, TXT o MD |

Se carichi più parti di registrazione insieme, scegli se unirle in un'unica registrazione o tenerle come fonti separate, poi premi **Carica**.

Una fonte aggiunta non cambia subito il testo: ha il pallino **Non ancora usata**. Per usarla premi **Aggiorna** (vedi [Fonti nuove](/guida/lezione#fonti-nuove)).

### La riga di una fonte

- **Stellina piena**: la fonte principale, quella che guida la scaletta. Con una registrazione è sempre l'audio. La stellina vuota, al passaggio del mouse, rende principale un'altra fonte.
- **Scudo**: affidabilità alta o bassa. Con affidabilità normale non c'è.
- **Maniglia** sulle registrazioni: trascinala, o usa **↑ ↓**, per cambiare l'ordine delle parti.
- **…**: **Modifica** e **Nota per l'IA**. Sulle registrazioni e sugli appunti **Modifica** cambia solo l'affidabilità.
- **×**: toglie la fonte.

Da 3 foto in su RT le raccoglie nel gruppo **Foto**, con le miniature.

### Le opzioni di un materiale

Le scegli quando aggiungi un materiale e con **Modifica** (la finestra si chiama **Modifica fonte**).

| Opzione | Scelte |
| --- | --- |
| **Pagine** | Tutte, oppure uno o più intervalli, come in [Nuova lezione](/guida/nuova-lezione#materiali). Se il file è già nell'archivio, vedi quali pagine hai già usato |
| **Cosa usare** | Testo · Testo e immagini · Solo immagini. Word, TXT e MD hanno solo testo |
| **Come usarla** | Guida: la fonte principale · Contesto: arricchisce la principale · Integra: può aggiungere unità |
| **Affidabilità** | Alta · Normale · Bassa |
| **Nota per l'IA** | Un'avvertenza su quel file, per esempio «la slide 12 ha un errore di segno» |

L'affidabilità conta solo nella [Verifica](/guida/verifica). Con una fonte ad affidabilità alta l'IA si attiene alla fonte, salvo errori gravi. Una fonte ad affidabilità bassa, da sola, non basta a confermare una definizione.

La nota per l'IA va all'IA insieme al testo e alle immagini di quel file.

### Cosa obbliga a ricostruire

Cambiare l'ordine delle registrazioni, cambiare la fonte principale o togliere una fonte già usata rifà la scaletta da zero. RT chiede conferma. Finché non premi **Ricostruisci**, **Rimetti com'era** annulla il cambio.

## Versioni

Ogni aggiornamento delle fonti lascia una versione: data, tipo (+ Estendi, ↻ Ricostruisci, ↶ Ripristino) e fonti aggiunte.

**Ripristina questa versione** torna a quella versione. RT salva prima lo stato attuale, quindi puoi tornare indietro. Lo studio non si cancella.

## Dati della lezione

**Titolo**, **Materia**, **Data e ora** e **Docente** si salvano quando esci dal campo o premi Invio.

Scrivi **Data e ora** così: `18/12/2026 · 10:30`. Se la scrivi in un altro modo, RT non la salva e sotto il campo compare «Usa gg/mm/aaaa · hh:mm».

**Commento per l'IA**: un'indicazione per tutta la lezione, fino a 4000 caratteri. Vale dalla prossima volta che rifai scaletta, rielaborazione o verifica.

## Riepilogo

- **Argomenti**: li scrive l'IA insieme alla scaletta.
- **Costo**: stima in dollari di quanto hai speso per questa lezione. **dettaglio** lo divide per fase.
- :icona-copy: **Copia argomenti e keywords**: argomenti e parole chiave di ogni unità, una per riga.
- :icona-tags: **Classificatore**: apre il pannello ([Arricchimento e Classificatore](/guida/arricchimento)).
- :icona-message-square: **Messaggi salvati**: le risposte che hai salvato con il segnalibro nella chat dello [Studio](/guida/studio). Ognuna mostra domanda, risposta e fonti; una correzione proposta si applica al testo con **Applica**. **Da guardare** vuol dire che il testo di partenza è cambiato dopo.
- :icona-scroll-text: **Copia log**: copia negli appunti il registro di questa lezione, da incollare in una segnalazione ([Problemi](/guida/problemi)).

## Fasi

Una lezione passa per cinque fasi:

| Fase | Cosa fa |
| --- | --- |
| **Preparazione** | Trascrive l'audio e legge i materiali |
| **Scaletta** | Divide la lezione in sezioni e unità |
| **Rielaborazione** | Scrive il testo di ogni unità |
| **Verifica** | Confronta il testo con le fonti |
| **Documento** | Prepara il documento che esporti |

Il pallino è verde se la fase è a posto, giallo se è parziale o va aggiornata, rosso se non è valida, grigio se non è ancora fatta. Passa il mouse sul pallino per sapere perché.

Accanto a ogni fase:

| Icona | Cosa fa |
| --- | --- |
| :icona-rotate-cw: **Rifai** | Rifà la fase, anche se è a posto. Per Rielaborazione e Verifica chiede conferma con il numero di unità. |
| :icona-sliders-horizontal: **Rifai con opzioni…** | Scegli **Da aggiornare** (solo le unità cambiate o mancanti), **Tutte** o **Scelte** (le unità che spunti, rifatte anche se valide), e aggiungi **Istruzioni aggiuntive**. Il pulsante dice quante unità rifà. |
| :icona-shield-check: **Segna come valida** | Per quando la differenza è voluta, per esempio dopo una modifica a mano. Le fasi che vengono dopo restano da rifare. |

Se una lavorazione finisce senza aver rifatto niente, la riga del job dice **nessuna unità rifatta**.

### Rifai la lezione

:icona-rotate-cw: **Rifai la lezione…**, sopra le fasi, crea una nuova versione della lezione. Mostra le fonti, con **+** per aggiungerne, e chiede cosa rifare:

| Scelta | Cosa rifà |
| --- | --- |
| **Solo le fasi mancanti** | Solo le fasi da fare. Con fonti nuove diventa **Aggiorna con le nuove fonti**. |
| **Tutte le fasi** | Scaletta, rielaborazione e documento, anche se aggiornati |
| **Tutto da capo** | Anche trascrizione e lettura dei documenti, che richiedono tempo |

Accanto al pulsante:

| Icona | Cosa fa |
| --- | --- |
| :icona-images: **Usa come contesto** | Le immagini che hai messo nelle unità entrano nella rielaborazione; quelle senza testo vengono prima descritte. Con una scaletta nuova si ricollocano per contenuto. |
| :icona-folder-input: **Usa come fonti** | Con **Tutto da capo**, i documenti e le immagini dell'arricchimento diventano fonti della lezione. |
| :icona-shield-check: **Includi la Verifica** | Aggiunge la Verifica. |

Puoi anche scrivere un commento per l'IA. Scaletta e rielaborazione rifatte costano di nuovo. Le versioni precedenti restano in **Versioni**.

Quando la scelta rifà la scaletta, un avviso :icona-compass: ricorda che bussola e stati delle unità ripartono da zero; restano nella versione di prima ([Studio](/guida/bussola#quando-rifai-la-lezione)).

Mentre una lavorazione è in corso, o mentre modifichi il testo, i pulsanti sono grigi.

## Job

L'ultima lavorazione della lezione. **ultimi 5** apre l'elenco, con **Annulla** su quelle in corso.

## Ripristinare la versione di RT

**Ripristina la versione di RT…** compare quando hai modificato il testo a mano. Testo, titoli, timecode e immagini tornano come li aveva scritti RT; le decisioni della Verifica restano. **Scarica e ripristina** salva prima il tuo testo in un file .md.

## Eliminare la lezione

**Elimina la lezione…**, poi scrivi `confermo`.

> [!WARNING]
> L'eliminazione cancella la lezione e tutti i suoi file, e non si annulla. Se ti serve ancora, prima usa **Esporta › Lezione (.rt)**.

## Aggiungere slide a una lezione già fatta

1. **+** › **Materiali (PDF, slide, foto)** e scegli il file.
2. Scegli le pagine con **Inizio** e **Fine** sull'anteprima e le opzioni, poi **Aggiungi**.
3. Nella barra **Fonti nuove non ancora usate** premi **Aggiorna** › **Estendi**.

Usa **Ricostruisci** se le slide cambiano l'ordine degli argomenti della lezione.

## Se qualcosa non va

- **I pulsanti delle fasi sono grigi con «Termina la modifica del documento».** Esci dal testo con **Esc** e aspetta qualche secondo.
- **Ho cambiato la data ma non è cambiata.** Il formato non era `gg/mm/aaaa · hh:mm`.
- **«Il testo della lezione contiene ancora questa parte».** Togliere una fonte già usata richiede **Ricostruisci**.
- **Di una presentazione .pptx RT legge solo il testo.** Per vedere le slide come immagini serve un convertitore: il **Convertitore delle presentazioni** in **Impostazioni › Lavorazione delle lezioni › Componenti**, oppure PowerPoint o Keynote.
