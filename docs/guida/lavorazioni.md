# Lavorazioni

Ogni lavoro che RT fa per te è una lavorazione: lavorare una lezione nuova, aggiornarla, generare domande, esportare. La pagina **Lavorazioni** le elenca tutte. La apri dalla voce con l'icona dell'attività nella barra laterale, sopra le Impostazioni.

## Il numero sulla barra laterale

Il numero sulla voce conta i job attivi, quelli che aspettano una tua decisione e i caricamenti in corso. Diventa arancione quando un job aspetta una tua decisione. Un **!** vuol dire che RT non ha un worker attivo (vedi in fondo).

Un secondo clic sulla voce ti riporta alla pagina da cui eri partito.

## Elenco

- **Stato** filtra l'elenco: **In coda**, **In esecuzione**, **Serve la tua decisione**, **In attesa del fornitore**, **Completato**, **Fallito**, **Annullato**.
- Se arrivi dal link di una lezione vedi solo i suoi job. **Mostra tutti** toglie il filtro.
- Ogni riga mostra il tipo di job, la lezione (o **Nuova lezione**), data e ora, e lo stato. I job attivi hanno la barra delle fasi.

Le fasi di una lavorazione sono spiegate in [Come RT lavora una lezione](/guida/come-funziona).

## Caricamenti

Quando crei una lezione, i file prima si caricano e poi nasce il job. Durante il caricamento la pagina mostra una riga **Caricamento** con la percentuale e **Annulla**. Se il caricamento non riesce compare **Non riuscito**: **Togli** cancella la riga.

## Dettaglio di un job

Clic sul nome del job. **Tutti i job** (←) torna all'elenco. In alto trovi la lezione, l'ora di creazione e i pulsanti; in fondo, **Eventi**, il registro del job in tempo reale.

| Pulsante | Quando c'è | Cosa fa |
| --- | --- | --- |
| **Annulla job** | Job non ancora finito | In coda o in attesa si ferma subito. In esecuzione si ferma al prossimo passaggio sicuro: intanto vedi «annullamento richiesto». |
| **Riprova** | Job fallito | Crea un job nuovo che riparte dalla fase fallita. Le unità già fatte non si rifanno. |
| **Chiudi** | Job fallito | Toglie l'avviso di errore dall'elenco delle lezioni. Il job resta qui. |
| **Chiudi e decidi dopo** | Scaletta o revisione da approvare | Chiude il job e tiene il lavoro fatto. La decisione resta da prendere nella lezione. |
| :icona-pencil-line: **Cambia i dati** | Esiste già una lezione con la stessa data, materia e ora | Riapre [Nuova lezione](/guida/nuova-lezione) con gli stessi file, per cambiare data, ora o materia. |
| **Configura** | Manca un modello | Apre le impostazioni dei modelli, o la configurazione guidata se non l'hai finita. |

Dopo **Riprova**, il job vecchio mostra «Hai già riprovato questo job» con il link al nuovo, e il nuovo ha il link **Tentativo precedente**.

## Quando un job ti aspetta

Un job in **Serve la tua decisione** è fermo finché non decidi. Il riquadro dice cosa serve e porta alla schermata giusta:

| Il job chiede di | Link |
| --- | --- |
| approvare la scaletta | **Rivedi la scaletta** |
| valutare le segnalazioni della Verifica | **Apri la Verifica** |
| completare i dati della lezione | **Apri la lezione** |

Dopo **Chiudi e decidi dopo** la lavorazione non riparte da sola: quando hai deciso, avvia tu le fasi successive dalla lezione.

## In attesa del fornitore

Succede con i modelli in modalità batch: le risposte arrivano entro 24 ore e costano meno. RT le riceve anche con la finestra chiusa, se lavora in background. Lo scegli in **Impostazioni › Aspetto e lettura › Chiudendo la finestra con la X**.

## Notifiche e uscita

Nell'app per Mac e Windows arriva una notifica di sistema quando un job finisce, fallisce o aspetta una decisione. Solo se RT non è in primo piano. Clic sulla notifica per aprire il job o la decisione.

Se esci da RT con job attivi, RT chiede conferma: «C'è 1 lavoro in corso. Uscendo si interrompe e riprende alla prossima apertura di RT.» Premi **Esci comunque** o **Annulla**.

## Se qualcosa non va

- **«Nessun worker attivo: i job restano in coda…».** La parte di RT che esegue i job non è partita. Esci da RT e riaprilo.
- **«Un altro job sta lavorando su questa lezione».** Su una lezione lavora un job alla volta. Aspetta che finisca e premi di nuovo **Riprova**.
- **Riprova non c'è.** Il job è già stato riprovato, oppure manca un modello: usa **Configura**.
- **Il job è fallito con un messaggio tecnico.** Apri **Dettagli** sotto l'errore e copia il testo in una [segnalazione](/guida/problemi).
