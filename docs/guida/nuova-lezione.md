# Nuova lezione

La finestra in cui dai a RT l'audio e i materiali di una lezione. Si apre con il **+** in cima alla barra laterale.

Si apre anche da sola, con i file già dentro, quando trascini file sulla finestra di RT o apri un .rt con un doppio clic. Dal [Calendario](/guida/calendario) si apre con giorno e ora già scelti.

## Avviso «Mancano ancora la chiave e i modelli»

Senza chiave e modelli RT carica e trascrive la lezione, poi si ferma prima della scaletta. **Completa la configurazione** riapre la configurazione guidata. La lezione si può riprendere dopo.

## Riquadro dei file

Trascina qui i file, o fai clic per sceglierli. RT separa da solo gli audio dai materiali.

| Tipo | Formati |
| --- | --- |
| Audio | m4a, mp3, wav, aac, flac, ogg, m4b, wma |
| Materiali | pdf, pptx, docx, txt, md, png, jpg, jpeg, heic |
| Pacchetti di lezioni | rt, zip |

Video (mp4, mov, mkv) non sono accettati: estrai prima l'audio. Un invio può pesare al massimo 2 GB in tutto.

I pacchetti non si mescolano con audio e materiali: una volta gli uni, una volta gli altri.

### Più audio

Con due o più audio compare l'elenco numerato. RT li mette in ordine di data di modifica: trascina la maniglia, o usa le frecce su e giù, per correggerlo.

L'icona accanto a «N parti» decide cosa diventano:

- **un'unica registrazione**, nell'ordine dell'elenco. È la scelta per una lezione registrata a pezzi.
- **fonti separate**, ognuna con la sua trascrizione.

### Materiali

Con un audio, aggiungi slide, PDF, foto o appunti con **+ Materiali**. Poi il **+** accanto alle miniature ne aggiunge altri.

Un clic su una miniatura apre le sue opzioni. Maiuscolo-clic e Cmd/Ctrl-clic ne selezionano più di una, Cmd/Ctrl+A tutte. Esc deseleziona. Le opzioni scelte valgono per tutti i file selezionati.

![Opzioni di un materiale: Contenuto, Ruolo, Affidabilità ed Elimina fonte](immagini/nuova-lezione-opzioni-fonte.webp)

| Gruppo | Icone, da sinistra | Cosa cambia |
| --- | --- | --- |
| **Contenuto** | Testo · Testo e immagini · Solo immagini | Cosa RT legge dal file. Con «Solo immagini» il file non dà testo, solo figure. Word, TXT e MD sono sempre solo testo. |
| **Ruolo** | Guida · Contesto · Integra | **Guida**: il testo su cui RT costruisce la scaletta. **Contesto**: RT lo consulta per completare e correggere. **Integra**: entra nella scaletta e può aggiungere unità che nell'audio non ci sono. |
| **Affidabilità** | alta · normale · bassa | Come la [Verifica](/guida/verifica) pesa il file rispetto all'audio. Dettagli in [Dettagli e fonti](/guida/dettagli). |

Con una registrazione la guida è sempre l'audio. Senza audio c'è sempre un materiale guida: RT sceglie per primo un testo, poi un PDF o un PPTX. Per cambiarlo, seleziona un altro file e premi **Guida**.

Le opzioni proposte per ogni tipo di file si cambiano in **Impostazioni › Lavorazione delle lezioni › Fonti**.

Sotto le icone:

- **Pagine** (solo PDF e PPTX): **Tutte le pagine** o **Intervallo di pagine**. Nell'anteprima, il primo clic su una pagina segna l'inizio, il secondo la fine.
- **Nota per l'IA**: un'indicazione su quel file, per esempio «la slide 12 ha un errore di segno». Si scrive un file alla volta.
- **Anteprima**: **Griglia** o **Pagina singola** (frecce ← e →).
- Il cestino toglie i file selezionati.

Un'icona d'archivio sulla miniatura vuol dire che il file è già nell'[Archivio](/guida/archivio). Se ne avevi usato solo una parte, l'intervallo di pagine riparte da dove eri rimasto.

## Ore dell'orario

Se hai un orario in [Calendario](/guida/calendario), sotto i file compaiono le ore del giorno. RT sceglie da solo l'ora in corso, o l'ultima finita, o la prima non ancora registrata. Le frecce cambiano giorno.

Un'ora con la spunta verde ha già la sua lezione; un'ora barrata è annullata. Non si possono scegliere.

La matita **Scrivi a mano** mostra i campi qui sotto. Senza orario per quel giorno i campi sono già aperti.

## Materia, Docente, Data, Ora

Materia e Data sono obbligatorie. Il titolo non si scrive: lo ricava l'IA dagli argomenti della lezione.

Data, materia e ora identificano la lezione:

- con l'**Ora**, una seconda lezione con gli stessi tre dati è la stessa lezione: RT si ferma con «Esiste già».
- senza Ora, la seconda lezione dello stesso giorno e materia diventa una lezione nuova, con «(2)» nel nome della cartella.

Una materia che non c'è ancora chiede conferma: **Crea «…»**, oppure **Usa «…»** se somiglia a una materia esistente.

## Commento per l'IA

Facoltativo, fino a 4000 caratteri. Vale per tutta la lezione: lo leggono scaletta, rielaborazione e revisione. Per esempio: «le registrazioni 2 e 3 si sovrappongono per qualche minuto», «il prof corregge la formula al minuto 40».

Per un'indicazione su un solo file usa la sua **Nota per l'IA**.

## Avvia e le tre opzioni

La frase sopra i pulsanti riassume cosa farà RT, per esempio «Dopo l'importazione: trascrizione, scaletta e rielaborazione con i materiali».

| Pulsante | Cosa fa |
| --- | --- |
| **Avvia** (triangolo) | Carica i file e avvia la lavorazione. |
| **Solo trascrizione** | Si ferma dopo la trascrizione: niente scaletta né rielaborazione. Serve un audio. |
| **Revisione** | Alla fine fa anche la [Verifica con LLM](/guida/verifica). |
| **Arricchimento** | Alla fine fa anche l'[Arricchimento](/guida/arricchimento). |

Revisione e Arricchimento usano l'IA e hanno un costo: vedi [Chiavi e costi](/guida/chiavi-e-costi). Puoi farli anche dopo, dalla pagina della lezione.

Se il motore di trascrizione non è ancora scaricato, la finestra lo dice: la lezione parte appena il motore è pronto. L'avanzamento è in **Impostazioni › Lavorazione delle lezioni › Componenti**.

Durante il caricamento puoi chiudere la finestra: il caricamento continua in [Job in corso](/guida/lavorazioni). Non chiudere RT finché non è finito. Finito il caricamento si apre la pagina della lezione, con l'avanzamento.

## Importare .rt e .zip

Trascina fino a 20 pacchetti e premi **Importa**. Con una sola lezione importata, RT la apre. Con più lezioni leggi «N importate, N già presenti, N rifiutate», con **apri** accanto a ognuna.

Se una lezione del pacchetto ha stessa materia, giorno e ora di una tua ma fonti diverse, scegli:

| Scelta | Cosa succede |
| --- | --- |
| **Rimpiazza la mia** | La tua lezione viene sostituita per intero: file, scaletta e stato dello studio. |
| **Tienile entrambe** | Restano tutte e due (non sempre disponibile). |
| **Non importarla** | Il pacchetto salta quella lezione. |

Prima di rimpiazzare RT propone **Scarica la copia e rimpiazza**: salva la tua lezione in un .rt, da reimportare se cambi idea.

## Se qualcosa non va

- **«Formato non supportato».** Il file non è nella tabella dei formati. Per un video, estrai l'audio; per una presentazione Keynote, esportala in PDF.
- **«Scegli o solo file audio/materiali o solo pacchetti .rt/.zip».** Togli i pacchetti e importali in un secondo momento.
- **«Esiste già».** Una lezione con stessa data, materia e ora c'è già: il link la apre. Cambia l'ora, o toglila, per crearne un'altra.
- **«Registrazione già presente».** Lo stesso audio è in un'altra lezione. **Apri la lezione** per andarci, **Crea comunque** per farne un'altra.
- **«Nessun convertitore per le slide».** Il convertitore delle presentazioni non c'è: con **Continua comunque** RT usa solo il testo delle slide. Per avere anche le immagini, esporta la presentazione in PDF.
- **«Il convertitore delle slide si sta scaricando».** Premi **Continua**: la lezione aspetta il convertitore e poi trasforma le slide in immagini.
- **File troppo grandi (limite 2048 MB).** Dividi l'audio in più file e caricali insieme come parti.
- **Trascino un file sulla finestra e non succede niente.** Alcuni formati accettati qui (m4b, heic) vanno trascinati dentro questa finestra, non sulla finestra di RT.
