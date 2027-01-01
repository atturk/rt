# Impostazioni

Qui scegli come RT lavora, legge e si collega. Ci arrivi con **Impostazioni** in fondo alla barra laterale.

Finché mancano chiave e modelli, in alto compare «Mancano ancora la chiave e i modelli»: **Completa la configurazione** riapre la configurazione guidata.
Un pallino su **Lavorazione delle lezioni** indica che manca un componente; su **Info e aggiornamenti**, che c'è un aggiornamento.

**Cerca impostazioni** trova le singole voci: un clic sul risultato apre la sezione e porta alla riga.

## Aspetto e lettura

- **Sfondo dei gruppi in Lezioni**: colore dei riquadri che raggruppano le lezioni nell'elenco (Colori, Grigi, Niente).
- **Zoom**: vale solo su questo dispositivo. Nell'app funzionano anche Cmd + e Cmd − (Ctrl su Windows).
- **Testo dello Studio**: font e dimensione del testo in [Studio](/guida/studio). **Il player segue l'unità** sposta l'audio quando cambi unità. **Media dell'unità sempre aperti** (spento) apre da solo le immagini dell'unità, anche in zen. **Inizia dalle previsioni** apre sulla [Bussola](/guida/bussola) le lezioni con tutte le unità ancora «Da imparare»; **«Ora dillo tu» a fine unità** ti fa raccontare a memoria, in fondo a ogni unità, cosa ricordi.
- **Stati delle unità**: gli stati che cicli con il tasto S o con un clic sull'icona dell'unità. Rinominali, cambia colore e icona, riordinali trascinandoli (o con Alt e le frecce), aggiungine altri con **Aggiungi stato**. Colore e icona si scelgono con un clic sull'icona dello stato. Con **Salta in Studio** le unità in quello stato non compaiono nello Studio; con **Considera come appresa** contano come apprese nell'avanzamento (percentuale, lezioni finite, fine prevista).
- **Sessioni e pause**: in cima il tuo tempo di studio su tutte le lezioni, con medie e ritmo. Sotto: **Usa stime dinamiche**, velocità di studio (15–600 parole al minuto), sessione veloce (45 minuti), pausa di base (10 minuti), bandierina, avvisi della modalità zen e suono a fine pausa. Il messaggio Telegram si sceglie in [Telegram](#telegram). Vedi [Bussola](/guida/bussola#impostazioni).
- **Copia**: cosa resta del formato quando copi testo da una lezione (grassetto, corsivo, evidenziazioni, colore).
- **PDF esportati**: il logo «Rielaborato con RT» con il QR del sito nella prima pagina. È lo stesso interruttore di [Supporta RT](#supporta-rt).
- **File salvati** (solo nell'app): apre il Finder (Esplora file su Windows) sul file appena esportato.
- **Lettura veloce**: velocità, **Lettera di fuoco**, pausa dopo la frase, partenza subito dalla parola selezionata, font per dislessia e suono a ogni parola, per la [lettura veloce](/guida/studio#lettura-veloce) dello Studio. Il muro di testo si regola nella lettura veloce, con l'icona dei cursori.
- **Audio**: velocità di riproduzione predefinita dell'audio delle lezioni.
- **Avvio all'accesso** (solo Mac): RT parte quando accedi al Mac, così le lavorazioni interrotte da un riavvio ripartono da sole.

### Chiudendo la finestra con la X

| Scelta | Cosa succede |
| --- | --- |
| **Continua a lavorare in background** (predefinita) | RT finisce i job in corso e riceve le risposte batch. L'icona resta nella barra dei menu (Mac) o accanto all'orologio (Windows): da lì riapri RT o scegli **Esci da RT**. |
| **Chiudi del tutto RT** | Come **Esci da RT**: i job in corso si fermano e riprendono alla prossima apertura. |

## Domande

Qui configuri come nascono le domande. Come si usano lo trovi in [Domande](/guida/domande) e [Ripasso](/guida/ripasso).

### Ripasso

- **Ripasso giornaliero**: la pagina Domande parte da quelle in scadenza. Spento, le scadenze spariscono e le domande le scegli tu.
- **Riepilogo a fine ripasso**: accendilo per ritrovare le risposte da rivedere e i dubbi sul testo. È spento all'inizio.
- **Conferma prima di eliminare una domanda**: spegnila per eliminare con un clic.

### Regole imparate dai tuoi voti

- **Usa i voti per migliorare le domande**: quando voti una domanda nel ripasso, RT aggiorna le regole di quella materia.
- **Rifornisci il pool automaticamente**: quando restano poche domande, RT ne genera altre in background. Ogni generazione è una chiamata al modello, quindi costa.
- **Controlla le domande prima di salvarle**: un controllo scarta le domande che violano le regole.
- **Soglia risposta corretta**: il punteggio minimo, dal 50 al 100%, perché una risposta aperta conti come corretta.

Sotto compare un gruppo per ogni tipo di domanda e materia che hai votato. Le regole sono testo: correggile a mano o premi **Rigenera** per farle riscrivere dai voti.

### Tipi personalizzati

Un tipo personalizzato è una domanda su misura per una materia, per esempio un esercizio o un caso clinico.
Parti da **Nuovo tipo**, da un file con **Importa** (.json) o da un modello della **Galleria dei modelli pronti** con **Usa**.

| Campo | A cosa serve |
| --- | --- |
| **Materie** | Il tipo compare solo nelle lezioni di queste materie. |
| **Cerca** | Cosa RT deve riconoscere nella lezione per proporre il tipo. |
| **Anche contenuti adatti** | Propone il tipo anche dove non c'è un esempio esplicito. |
| **Unità consecutive** | Due unità vicine marcate vanno al modello insieme. |
| **Chiedi** | Come scrivere la domanda. La risposta è sempre testo. |
| **Correzione** | Corregge sul **Testo della lezione** o su una **Soluzione attesa** generata. |
| **Varianti** | Domande simili con dati diversi: **No**, **Dopo la risposta** (in background) o **Subito**. Da 1 a 3 per domanda. |

Prima di salvare, apri **Prova su un'unità**: scegli una lezione e un'unità e guarda cosa uscirebbe, senza salvare niente.

## Materie e calendario

- **Materie**: l'elenco che RT propone nel campo Materia, ciascuna con i suoi docenti. Un docente scritto in una lezione o nel calendario si aggiunge da solo.
- Togli una materia con la X. La X c'è solo per le materie senza lezioni; se la materia è ancora nell'orario, RT te lo dice e la lascia.
- **Avviso lezioni mancanti**: segnala le ore dell'orario per cui non hai ancora caricato la lezione.
- **Giorni nel calendario**: i giorni della settimana che il calendario mostra; di partenza da lunedì a venerdì. Un giorno nascosto tiene il suo orario, non conta nelle lezioni mancanti e non cambia quando incolli uno stampo; riaccendendolo ricompare.
- **Orario del calendario**: esporta o importa l'orario settimanale in un file .rtcal. Importando, RT avvisa se sostituisce l'orario attuale. Vedi [Calendario](/guida/calendario).

## Editor e scorciatoie

- **Barra di formattazione**: la barra sopra il testo delle lezioni per grassetto, corsivo, liste e link.
- Sotto, ogni comando con la sua combinazione. Fai clic sulla combinazione e premi i tasti nuovi. Se sono già usati da un altro comando, **Scambia** li inverte. **Ripristina tutte** torna ai valori iniziali.

L'elenco completo è in [Scorciatoie](/guida/scorciatoie).

## Lavorazione delle lezioni

### Trascrizione

| Motore | Quando |
| --- | --- |
| **RT** (consigliato) | Trascrive sul tuo computer, senza internet e senza costi. Serve il componente **Motore di trascrizione RT**. |
| **Server personalizzato** | Un tuo server di trascrizione: Base URL, Modello e, se serve, chiave. Deve rispondere con segmenti temporizzati (verbose_json). |

Il motore vale anche per le risposte vocali del ripasso.

### Componenti di RT

Programmi che RT scarica a parte, da solo, quando si avvia. Ogni scheda mostra lo stato (Non scaricato, In download, In pausa, Pronto, Errore) e i pulsanti **Scarica**, **Pausa**, **Riprendi**, **Elimina**.

| Componente | Peso circa | Senza |
| --- | --- | --- |
| **Motore di trascrizione RT** | 500 MB su Mac, 900 MB su Windows | Niente trascrizione con il motore RT. |
| **Browser per PDF e catture** | 110 MB | Niente PDF né visualizzazioni. Su Windows RT usa intanto Edge o Chrome, se ci sono («In uso: …»). |
| **Convertitore delle presentazioni** | 290 MB | Dai .pptx RT legge solo il testo. Se trova un programma per le presentazioni già installato, per esempio PowerPoint, usa quello («In uso: …»); su Mac, in mancanza, Quick Look, con qualità ridotta. Il componente si scarica solo su Mac con Apple Silicon e su Windows. |

Un download interrotto riprende da dove era arrivato.

### Scaletta, fonti, arricchimento, velocità

- **Approvazione della scaletta**: **Procedi da sola** (predefinita), **Attendi qualche secondo** (10 di predefinito, modificabili) o **Aspetta sempre me**. Con **Aspetta sempre me** la lavorazione si ferma finché non approvi.
- **Fonti**: le scelte già pronte in [Nuova lezione](/guida/nuova-lezione) per Slide, Documenti e Immagini. Per Word, TXT e MD RT usa sempre solo il testo.
- **Arricchimento**: quanti elementi generati al massimo per lezione (**Proporzionale**, **Numero fisso**, **Disattivato**) e quanto deve essere utile una proposta per essere accettata. Vedi [Arricchimento](/guida/arricchimento).
- **Lavora in parallelo**: acceso, RT rielabora le macro-sezioni insieme e fa più job contemporaneamente. Spento, rielabora un'unità dopo l'altra con tutto il testo precedente come contesto: più lento.

### Spesa

Imposta **Soglia di spesa per lezione (USD)** per l’elaborazione in coda e le sue fasi. RT si ferma prima di un invio che può superare la soglia o costa una cifra sconosciuta. Lascia il campo vuoto per disattivarla.

Apri **Rivedi la spesa** per vedere le stime locali, le richieste senza stima e i lotti in corso. Usa **Conferma e riprendi** per autorizzare il resto della lavorazione. Per gli importi fatturati, controlla il tuo fornitore.

## Modelli e connessioni

Una **connessione** è un fornitore con le tue chiavi. Come ottenere una chiave e quanto si spende: [Chiavi e costi](/guida/chiavi-e-costi).

### Modelli per fase

Per ogni fase scegli connessione e modello. Il menu dei modelli è lo stesso della configurazione guidata: prezzo, **Consigliato** e temperatura. L'icona **Prova** fa una chiamata minima per controllare che il modello risponda (non c'è per **Generazione immagini IA**: una prova costerebbe un'immagine). Il modello si salva quando lo scegli dall'elenco, o quando scrivi un ID nuovo e premi Invio; un nome lasciato a metà non si salva e il campo torna al modello di prima.

| Fase | Cosa fa |
| --- | --- |
| **Scaletta** | La scaletta. |
| **Rielaborazione** | La rielaborazione delle unità. |
| **Verifica** | La verifica degli errori scientifici. |
| **Domande** | Le domande del ripasso. |
| **Descrizione immagine** | Legge slide e immagini. Serve un modello che veda le immagini. |
| **Arricchitore**, **Visualizzazione**, **Generazione immagini IA** | L'[arricchimento](/guida/arricchimento). |
| **Chat dello Studio** | La chat dello Studio. Se non la scegli, usa il modello della Verifica. |

Il termometro nel campo Modello regola la **temperatura**: più bassa, testo più prevedibile e fedele. Senza una scelta RT usa un valore consigliato per la fase (0.3 per Scaletta e Rielaborazione). È sbiadito sui modelli che non accettano la temperatura.

Alcuni modelli compaiono anche come «batch (−50%, risposte entro 24 h)»: costano la metà, ma la risposta può arrivare dopo ore. Con il batch, lascia RT in background.

L'etichetta **Consigliato** e l'ordine nel selettore arrivano da una lista che RT aggiorna da internet al massimo una volta al giorno.
**Generazione immagini IA** mostra solo modelli che creano immagini, **Descrizione immagine** solo modelli che leggono immagini.
Se l'elenco non si scarica, il selettore mostra tutti i modelli noti.

### Connessioni

- **Chiavi**: una o più. Con più chiavi RT le alterna. Una chiave salvata non si rilegge: si sostituisce o si elimina.
- **Modelli e costi**: il prezzo in dollari per milione di token di ogni modello. Per OpenRouter i prezzi si compilano da soli (in grigio) e il costo di ogni chiamata è quello addebitato davvero. Per gli altri servizi, se manca il prezzo, RT non stima il costo.
- **Nuova connessione**: il pulsante in fondo all'elenco apre il modulo. OpenRouter, Google AI Studio, DeepSeek o un servizio OpenAI-compatible (con la sua Base URL).

### Avanzate

**Route avanzate**, **Modelli decisionali** e **Istruzioni dei prompt** servono a chi vuole cambiare come RT instrada le chiamate o il testo dei prompt. In **Route avanzate** il cestino accanto al modello elimina una route secondaria salvata.
Per usare RT non serve toccarle. Un prompt modificato si riporta all'originale con **Ripristina predefinito**.

## Telegram

1. Accendi **Ricevi le notifiche su Telegram**.
2. In Telegram apri @BotFather e crea un bot con /newbot.
3. Incolla il **Token del bot** in RT.
4. Scrivi un messaggio qualsiasi al tuo bot, poi premi **Collega**.

Se RT non trova il messaggio, scrivi di nuovo al bot e riprova, oppure usa **Inserisci l'ID a mano**.
In **Ricevi una notifica quando…** scegli gli eventi. Telegram manda solo avvisi: il ripasso si fa nell'app.

## Accesso da altri dispositivi

Telefono, tablet, un altro computer e agenti: vedi [Altri dispositivi](/guida/altri-dispositivi).

## Info e aggiornamenti

- **Info**: versione, canale e cartelle in uso. Copiale in una segnalazione.
- **Aggiornamenti**: con **Beta** ricevi anche le versioni di prova. **Controlla ora** cerca una versione nuova. Durante il download puoi continuare a usare RT; alla fine premi **Installa e riavvia**.
- **Novità**: cosa è cambiato in ogni versione.
- **Spazio e cache**: **Svuota la cache** cancella audio e forme d'onda temporanei, che RT ricrea quando servono. **Alleggerisci l'audio delle lezioni** converte WAV e FLAC in AAC (.m4a) e i PNG in WebP, e cancella gli audio uniti o grezzi non più usati.
- **Configurazione guidata**: riapre la configurazione passo passo (connessioni, modelli, Telegram).
- **Lezione di esempio**: crea di nuovo **Introduzione a RT**, se l'hai eliminata, e la apre. È spento finché c'è una lezione con quel titolo.
- **Scollega questo dispositivo** (solo da telefono, tablet o un altro browser): toglie l'accesso a quel dispositivo. Per rientrare inquadra un nuovo QR dal computer. Nell'app sul computer questa voce non c'è.

> [!WARNING]
> **Alleggerisci l'audio delle lezioni** sostituisce i file originali: un WAV convertito non torna WAV. Se ti servono gli originali, fai prima un backup.

## Avanzate

Nell'app sul computer:

| Gruppo | Voci |
| --- | --- |
| **Dati e backup** | Apri cartella dati, Mostra registri, Backup completo, Esporta tutto, Importa archivio o backup, Ripristina pre-aggiornamento. Vedi [Dati e backup](/guida/dati-e-backup). |
| **Assistenza** | Diagnostica, Controlla permessi, **Copia registri** e **Salva registri** (ultime 12 ore, senza chiavi né token). |
| **Accesso e finestra** | Copia token, Scollega gli altri dispositivi, Apri nel browser. |
| **Applicazione** | Chiudi RT. |

Dal browser o dal telefono restano solo **Esporta tutto**, **Importa archivi di lezioni**, i registri e **Chiudi RT** (solo dal computer su cui gira RT).

- **Apri nel browser** è spento finché non attivi l'accesso dalla rete in **Accesso da altri dispositivi**.
- **Copia token** serve solo a script e strumenti per sviluppatori.
- **Scollega gli altri dispositivi**: telefoni, tablet e browser collegati escono e per rientrare devono inquadrare un nuovo QR. Il computer resta collegato e il token non cambia.

> [!WARNING]
> **Ripristina pre-aggiornamento** sostituisce i dati attuali con quelli salvati prima dell'ultimo aggiornamento. Quello che hai fatto dopo si perde.

## Bug e feedback

**Proponi una funzione** apre il modulo nel browser. Per un problema:

1. Premi **Segnala un bug**, poi **Salva il file**. RT crea uno .zip con i registri delle ultime 12 ore, senza chiavi, nomi, titoli delle lezioni, immagini o audio.
2. Premi **Apri il modulo** e allega il file.

Cosa contiene il file e chi lo riceve: [Privacy](/guida/privacy#segnalazioni-di-bug-e-idee).

## Supporta RT

Il pulsante blu in fondo alla barra delle Impostazioni.

- **Condividi i file fatti con RT**: lascia il logo «Rielaborato con RT» nella prima pagina dei PDF.
- **Aiuta altri studenti**: il server Discord, dove gli utenti si rispondono a vicenda. È pubblico: non incollare chiavi, token o registri. Per i registri usa [Bug e feedback](#bug-e-feedback).
- **Dona con Ko-fi**: apre Ko-fi nel browser (carta o PayPal). **Ho già donato** ferma il promemoria per 182 giorni.

Il promemoria è un pulsante **Supporta RT** nella barra laterale. Compare dopo 20 giorni d'uso. Un clic apre questa pagina e lo nasconde per altri 20 giorni d'uso; un clic lungo lo nasconde per 30.

## Se qualcosa non va

- **«Mancano ancora la chiave e i modelli» non sparisce.** Servono una connessione con una chiave salvata e connessione e modello per **Scaletta**, **Rielaborazione** e **Verifica** in **Modelli per fase**.
- **Prova fallisce sulla Descrizione immagine.** Il modello scelto non legge le immagini: scegline uno con Vision.
- **Un componente resta In download o dà errore.** Premi **Pausa** e **Riprendi**, oppure **Riprova**. Il download riparte da dove era arrivato.
- **Non riesco a togliere una materia.** Ha ancora lezioni, oppure è usata nell'orario: cambiala nelle ore del [Calendario](/guida/calendario).
- **La lezione è ferma su «scaletta».** **Approvazione della scaletta** è su **Aspetta sempre me**: approvala dalla lezione, o scegli **Procedi da sola**.
- **Telegram non riceve niente.** Controlla che **Ricevi le notifiche su Telegram** sia acceso e che l'evento sia spuntato in **Ricevi una notifica quando…**.
