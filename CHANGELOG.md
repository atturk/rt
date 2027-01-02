# Novità di RT

## 4.3.16b8 — 2027-01-02

### Novità
- Lezioni, «Abilita pianificazione» nelle impostazioni: le lezioni con una data futura stanno in cima nel gruppo «In programma», con «Oggi» e «Domani»; nel calendario restano in programma finché l'ora non passa.

### Modifiche
- Lavagna: si stampano anche gli schemi fitti scritti a mano; prima «Stampa» dava l'errore «Part exceeded maximum size».
- Stampe della lavagna più nitide: tengono il dettaglio delle foto. Quelle già fatte si rifanno con «Modifica» e poi «Aggiorna la stampa».
- Visore: nel tema scuro le stampe della lavagna si aprono scure, come nel testo.
- Calendario: cambiando data a una lezione collegata a mano, la vecchia ora si libera.
- Lezioni: una lezione senza titolo tiene il suo nome quando cambi data o materia; prima diventava «Lezione».
- Editor della lezione: sotto un'immagine in mezzo al testo il clic mette il cursore sulla riga giusta.
- Editor della lezione: Annulla e Ripeti funzionano anche nelle celle delle tabelle.

## 4.3.16b7 — 2027-01-02

### Novità
- Esportazione: una sola schermata per PDF, lezione .rt, fonti e Markdown, per una o più lezioni. Si apre con un clic su «Esporta», dalla lezione o dalla selezione.
- PDF: anteprima del file vero. Margini e immagini si trascinano sul foglio; carattere, dimensione, interlinea e il resto si cambiano dal pannello, e si possono tenere come predefiniti.
- PDF di più lezioni: «Salva e passa al successivo», «Salva tutti con impostazioni predefinite» oppure un solo PDF con i segnalibri.
- PDF: le lezioni senza documento finale si preparano da lì, una o tutte insieme.
- Arricchimento: la didascalia (testo alternativo) di un'immagine si modifica dalla barra delle immagini scelte; vale nel testo, nel visore e nel PDF. Vuota, torna quella automatica.
- Esportazione: se chiudi per sbaglio il riquadro con «Salva» e «Condividi», «Riapri» lo riporta subito. Per 24 ore ritrovi i file in «Ultime esportazioni», l'orologio in alto nella schermata di esportazione, anche da un altro dispositivo e senza rifare il file.
- Zen: l'icona del timer si può togliere; il timer resta con T.
- Studio e zen: l'icona del timer può restare sempre dello stesso colore, senza seguire la barra.

### Modifiche
- PDF e pagina della lezione: le tabelle sono disegnate come tabelle, non più come testo con le barre.
- Editor della lezione: sotto una formula su riga propria o un riquadro di arricchimento il clic mette il cursore nel punto giusto; prima poteva finire qualche riga più in basso.
- Editor della lezione: modificando una cella di una tabella non si perdono più gli spazi, l'allineamento delle colonne e le formule con le barre, come $|x|$, che facevano sparire l'ultima colonna. Il testo resta nella cella anche se nel frattempo la pagina scorre.
- Esportazione «Debug (senza media)» tolta dal menu: tornerà in Impostazioni › Avanzate.
- Tempo di studio: con lo Studio aperto su due dispositivi lo stesso tempo conta una volta sola.
- Stato delle unità e sessione di studio: cambiati su un dispositivo, si aggiornano subito anche sull'altro.
- Condivisione: se chiudi il menu di condivisione senza scegliere, il riquadro resta aperto.
- Condivisione di più lezioni da tablet o telefono: se lo scaricamento è lungo, basta premere di nuovo «Condividi», senza riscaricare.
- Zen: T apre il timer anche con «Nascondi la barra mentre leggi».
- Lavagna: «Scorri indietro fino al contenuto» è intero e al centro, non più tagliato a sinistra.

## 4.3.16b6 — 2027-01-01

### Novità
- Ricerca: in Lezioni e nei filtri delle Domande si cerca per campi come nel browser di Anki, per esempio «docente:ferri materia:pat*», con or, -, parentesi, is:, prop: e rated:. Gli esempi sono sulla «i», il resto nella pagina Ricerca della Guida.
- Backup: a fine backup RT mostra la chiave che apre le chiavi API, da vedere e copiare per salvarla altrove.
- Importa: se il backup viene da un altro computer, RT chiede quella chiave e ritrova le chiavi API.
- Tablet e telefono: aprendo RT, se sul computer è aperta una lezione, propone di aprirne la lavagna.
- Lavagna sul tablet: se sul computer cambi lezione compare un avviso con «Cambia lavagna»; sparisce se torni a quella di prima.
- Ripasso su più dispositivi: lo cominci sul computer e sul tablet riprendi dalla domanda seguente, anche con domande scelte dai filtri; aperto su entrambi, avanza insieme. Una risposta cominciata non si perde.
- Lavagna flottante: dallo Studio si stacca e sta accanto al paragrafo, con il testo che le gira intorno. Si trascina, si ridimensiona, resta dove la lasci anche in zen; se è lontana, il suo pulsante la riporta dove si legge.
- Stampa: mette nel testo quello che si vede nella lavagna. Da lì «Modifica» riapre la lavagna in quel punto, e «Togli» si può annullare.

### Modifiche
- Archivio: il dettaglio di una lavagna mostra tutte le sue immagini, non solo le prime 12.
- Archivio: eliminando una presentazione si elimina anche la sua anteprima.
- Archivio: se manca il file di una fonte, RT non riprova più a ogni avvio; aspetta che il file torni.
- Suggerimenti «i»: aperti con un clic non si chiudono più da soli quando scorre un altro elemento.
- Lavagna: la penna non chiude più da sola i cerchi e le lettere lasciati aperti (una «u» piccola diventava «o»).
- Lavagna sul Mac e in Safari: foto coi colori giusti nel tema scuro e scritte col carattere giusto.

## 4.3.16b5 — 2027-01-01

### Novità
- Domande: una pagina sola, dalla barra, per tutte le domande. Prende il posto di «Ripasso di oggi» e del ripasso di lezione, selezione e unità.
- Domande: filtro per tipo e per unità, selezione una per una che resta cambiando filtro, risposte date sotto ogni domanda; modifica, segna ed elimina dall'elenco.
- Ripasso: una domanda a cui rispondi bene torna dopo 7 giorni, poi 16, poi 35; se sbagli si riparte.
- Ripasso: massimo di domande in scadenza al giorno, 20 all'inizio. Non vale per lezioni, unità e domande scelte da te.
- Ripasso: elimina o modifica la domanda mentre rispondi.
- Impostazioni: Lezioni, lezione, Studio, zen, lettura veloce, Domande, Archivio e Calendario hanno le proprie, in un pannello a destra. La ricerca nelle Impostazioni trova anche quelle.
- Studio: scegli cosa apre la vista divisa. Studio e zen: il timer si personalizza, con altezza della barra e numeri nella barra, nel pulsante o nascosti.
- Timer: «+» e «−» da 15 secondi accanto alla durata e «i» con la tua velocità di studio.
- Lavagna: si apre in una finestra separata, per un secondo monitor.
- Lavagna: se la connessione cade continui a disegnare; le modifiche partono quando torna.
- Archivio: le lavagne delle lezioni, con il filtro «Lavagne».

### Modifiche
- Installer per Mac più leggero: da 205 a 116 MB, senza download in più.
- Verifica: aprendo un link a un'unità con segnalazioni aperte l'indirizzo conserva l'unità.
- Trascrizione su Windows: il motore non manda più dati d'uso a Microsoft.
- Timer: barra e pulsante vanno dal verde al giallo, all'arancione e al rosso; partito il conto il riquadro si chiude.
- Zen: la barra del timer non copre più il testo, e aprire la barra in alto non lo muove.
- Lavagna: i tratti veloci della penna non si spezzano più in segmenti.
- Ripasso: «Salta» rimette la domanda in fondo; saltare una domanda già fatta non la riporta più «da porre».
- Ripasso: «sbagliata» segue ovunque la soglia «Corretta da», nel pannello della pagina Domande.
- Ripasso: «Ripasso giornaliero» spento toglie solo le scadenze, la pagina Domande resta.

## 4.3.16b4 — 2027-01-01

### Novità
- Lavagna: ogni lezione ha un foglio dove scrivere, disegnare e raccogliere le immagini, accanto al testo nello Studio (⇧M › Lavagna) o a tutto schermo.
- Lavagna: aggiungi più immagini insieme dall'unità, dalla lezione o dal dispositivo; le ritagli, e le scritte sopra le seguono.
- Lavagna: apri la stessa dall'iPad con un QR, anche con Apple Pencil; le modifiche passano subito da un dispositivo all'altro.
- Lavagna: incolla il link di un video di YouTube o Vimeo per vederlo lì.
- Arricchimento: anteprima della lavagna in cima al pannello e «Metti in lavagna» sulle immagini.

## 4.3.16b3 — 2026-12-31

### Novità
- Ripasso di oggi: ha la sua voce nella barra, pone le domande una dopo l'altra e si filtra per lezione, data, esito, scadenza e testo.
- Studio: lavagna accanto o sopra il testo (⇧M), anche nelle unità senza immagini.
- Studio: timer (T).
- Impostazioni: la ricerca trova le singole voci e porta alla riga giusta.

### Modifiche
- Bussola: la pausa si imposta anche con i secondi.
- Nuova lezione: nuovi campi per data e ora.
- Verifica: «Confronta testo e fonte» trova la pagina anche quando la segnalazione cita prima il trascritto e poi le slide.
- Windows: le miniature non danno più errore quando si caricano insieme.

## 4.3.16b2 — 2026-12-31

### Novità
- Lezioni: «Ripasso di oggi» raccoglie le domande in scadenza, anche di lezioni diverse; puoi filtrare per materia o rimandare a domani. Si spegne in Impostazioni › Domande.
- Calendario: «Prepara lezioni» abbina più registrazioni alle ore, unisce le parti della stessa lezione e mostra un riepilogo prima di accodare.
- Verifica: «Confronta testo e fonte» mostra il passaggio accanto alla pagina citata.
- Ripasso: riepilogo a fine sessione con le risposte da rivedere e i dubbi aperti sul testo (spento; Impostazioni › Domande › Ripasso).
- Impostazioni: soglia di spesa per lezione. RT si ferma e chiede conferma prima di superarla.

### Modifiche
- Backup: RT controlla la copia prima di ripristinarla e, se è danneggiata, non tocca i dati attuali.
- Verifica: se il registro delle decisioni è illeggibile RT si ferma e lo dice, senza sovrascriverlo.
- Lavorazioni: importazioni interrotte, lotti batch e «Riprova» riprendono senza rifare o perdere il lavoro.
- Telefono e tastiera: comandi, titoli e messaggi d'errore sistemati in Lezioni, Studio, Archivio, Calendario e Impostazioni.
- Lezioni: eliminare una lezione mentre l'elenco si aggiorna non dà più errore.

## 4.3.16b1 — 2026-12-31

### Novità
- Studio: con il player aperto, Spazio mette in pausa e fa ripartire l'audio.
- Studio, chat: seleziona un pezzo dell'unità con la chat aperta e compare sopra il campo; parte con il prossimo messaggio, così chiedi proprio di quello.
- Studio, chat: i numeri delle unità nelle risposte, come [2.1], aprono l'unità, anche nei messaggi salvati.
- Studio: nuova opzione «Media dell'unità sempre aperti» (spenta): le immagini dell'unità si aprono da sole, anche in modalità zen.
- Lettura veloce: R ricomincia l'unità.
- Bussola: mentre scegli la sessione, il suggerimento del mirino dice anche quante unità hai selezionato e quante ne restano da studiare.

### Modifiche
- Bussola: il titolo dell'unità si allarga in ogni riga senza punteggi e mentre scrivi o registri la previsione; tempo studiato e stima restano su una riga.

## 4.3.15 — 2026-12-28

Raccoglie le beta da 4.3.15b1 a 4.3.15b7: previsioni e sessioni di studio con pause nella bussola, tempi di studio misurati, lettura veloce rinnovata, chat in modalità zen, più intervalli di pagine per file e domande più precise.

### Novità

- **Previsioni prima di studiare**: nello Studio una prima pagina con i titoli delle unità, dove scrivi o dici cosa ti aspetti; RT dà copertura, correttezza e attinenza. Si apre da sola quando tutte le unità sono ancora «Da imparare» (Impostazioni › Inizia dalle previsioni). Si può dimenticare una previsione, nasconderla in modalità zen, e i suoi costi compaiono in Costi.
- **Sessioni e pause nella bussola**: fissa la prossima sessione con due clic sui mirini o con «Sessione da ~45 min»; ogni unità ha la sua stima. A fine sessione la bussola diventa gialla e puoi metterti alla prova, avviare la pausa col conto alla rovescia o saltarla; a fine pausa RT suona e manda un messaggio su Telegram. Con la lezione tutta appresa la bussola diventa verde finché non apri il riepilogo. Una bandierina nella barra delle unità, e in alto a sinistra in modalità zen, dice quante unità mancano alla pausa.
- **Tempi di studio misurati** nella bussola, nel pannello «i» dei gruppi e in Impostazioni: totale, per lezione e per unità, con l'intervallo di ogni sessione al passaggio del mouse. Il tempo conta anche quando passi ad Anki o a un'altra app con RT accanto. «Usa stime dinamiche» si può spegnere per usare solo la velocità di studio impostata (da 15 a 600 parole al minuto).
- **Lettura veloce**: un muro di testo compatto con righe della stessa larghezza e la parola al centro, che resta visibile anche mentre leggi (Muro di testo › Mentre leggi); in pausa si scorre tutta l'unità e un clic su una parola riparte da lì.
- **Chat in modalità zen** con C o con l'icona; si allarga trascinando il bordo e mostra le tabelle. In zen D, P e C aprono domande, player e chat.
- **Più intervalli di pagine per file** in Nuova lezione, Aggiungi fonte, Riesegui con opzioni e Archivio › Aggiungi a una lezione: ⌘ o Ctrl + clic, oppure scritti a mano come «1-3, 7-9». Per una PPTX nuova «Converti ora» mostra subito le slide vere.
- **Rifai la lezione**: con «Usa come contesto» le immagini nelle unità entrano nella rielaborazione; con «Usa come fonti» e «Tutto da capo» i documenti dell'arricchimento diventano fonti.
- **Scorciatoie**: nella pagina della lezione S, D, I, V e A aprono Studio, Domande, Dettagli, Verifica e Arricchimento; in Studio B apre la bussola. Nel visore ⌘C (Ctrl+C su Windows) copia l'immagine; mentre registri una risposta ⌘Invio trascrive e invia.
- «Ora dillo tu» a fine unità, da accendere in Impostazioni › Aspetto e lettura.

### Modifiche

- Domande mirate più specifiche, con la risposta attesa salvata e mai dentro la domanda; quiz senza opzioni che suggeriscono quella giusta; domande generate insieme che non chiedono la stessa cosa; nelle vaste la completezza si misura sulla scaletta.
- Rifare la scaletta azzera bussola e stati delle unità, che restano nella versione di prima; Estendi li tiene.
- Bussola con righe della stessa altezza e titoli che scorrono col mouse; la Guida ha una pagina Bussola con un esempio.
- Aggiungi fonte e Modifica fonte come in Nuova lezione, con Inizio e Fine sull'anteprima; campi di Nuova lezione più leggeri.
- «Finisce una pausa di studio» è tra gli eventi di Impostazioni › Telegram.
- Interattivi: RT controlla le linee delle etichette e fa correggere il disegno se serve.
- Se la cartella dati viene copiata o spostata, RT aggiorna da solo i percorsi delle lezioni, dopo una copia del database.

### Correzioni

- Il download del browser per PDF e catture riprende da dove era invece di ripartire da zero; su Windows la finestra non è più bianca all'avvio, Esci non lascia errori e LibreOffice non resta fermo al 99%; l'avviso Telegram riprova se la rete si interrompe; sessioni e previsioni finiscono nel database e nei backup; se l'archivio cifrato delle chiavi non si apre, una chiave nuova va nel file .env con un'icona di avviso in Connessioni; sul Mac una chiave del portachiavi letta male non viene più sostituita da una vecchia; una copia di prova dell'app non tocca più l'RT installato; Estendi con una nota di testo non crea unità in più; una lezione aperta non interroga più il classificatore ogni 5 secondi; altre piccole correzioni della bussola.

## 4.3.15b7 — 2026-12-28

### Novità
- Modalità zen: in alto a sinistra una bandierina dice quante unità mancano alla pausa e diventa gialla quando la pausa è pronta; un clic apre la bussola. Domande, player e chat si aprono da tastiera (D, P, C). Nelle impostazioni zen i colori Irlen sono tondini.
- Tempi di studio misurati nella bussola, nel pannello «i» dei gruppi e in Impostazioni: totale, per lezione e per unità. Passando sul tempo di una sessione si vede l'intervallo dall'inizio alla fine.
- Il tempo di studio conta anche quando passi ad Anki o a un'altra app con RT accanto; con RT su un'altra scrivania o ridotto a icona conta ancora per 90 secondi se usi mouse o tastiera.
- Impostazioni › Sessioni e pause: «Usa stime dinamiche»; spenta, le stime usano solo la velocità di studio.

### Modifiche
- Una pausa avviata resta nella bussola anche se apri un'altra sessione e poi rimane come riga, finita o saltata; una pausa saltata non manda il messaggio Telegram.
- I ritmi misurati fino alla 4.3.15b6 non contano più per le stime, perché non contavano il tempo passato in altre app; i tempi restano.

### Correzioni
- Sessioni e previsioni delle lezioni ora finiscono nel database e nei backup, non in una cartella ricreata al vecchio percorso della lezione.
- Se l'archivio cifrato delle chiavi non si apre, una chiave nuova si salva nel file .env invece di dare errore; in Connessioni un'icona lo segnala.

## 4.3.15b6 — 2026-12-28

### Novità
- Nuova lezione, Aggiungi fonte e Riesegui con opzioni: più intervalli di pagine per file (⌘ o Ctrl + clic, oppure scritti a mano come «1-3, 7-9»), con l'anteprima dell'intervallo al passaggio del mouse.
- Archivio: anche «Aggiungi a una lezione…» accetta più intervalli di pagine.
- Nuova lezione: per una PPTX nuova, «Converti ora» mostra subito le slide vere; la lezione poi usa la stessa conversione.
- Lettura veloce: il testo intorno resta visibile anche mentre leggi (Muro di testo › Mentre leggi; 0 = solo in pausa).

### Modifiche
- Nuova lezione: campi Materia, Docente, Data e Ora più leggeri.
- Telegram: «Finisce una pausa di studio» è tra gli eventi di Impostazioni › Telegram e non più in Aspetto e lettura.
- Bussola: finché non ci sono previsioni i titoli delle unità sono più larghi; il titolo intero è nel suggerimento.

### Correzioni
- Telegram: se la rete si interrompe, l'avviso riprova invece di perdersi.

## 4.3.15b5 — 2026-12-28

### Novità
- Studio, chat: si usa anche in modalità zen, con C o con l'icona nella barra in alto; si allarga trascinando il bordo sinistro (RT ricorda la larghezza, doppio clic la riporta com'era); risposte e messaggi salvati mostrano le tabelle.
- Bussola: bandierina di fine sessione nella barra delle unità, gialla quando la pausa è pronta; «Dimentica la previsione»; la previsione si può nascondere in modalità zen.
- Visore delle immagini: ⌘C (Ctrl+C su Windows) copia l'immagine aperta a piena risoluzione; degli elementi interattivi copia l'istantanea.
- Mentre registri una risposta, ⌘Invio ferma, trascrive e invia.
- I costi delle previsioni compaiono in Costi.

### Modifiche
- Bussola: tutte le righe hanno la stessa altezza, con punteggi compatti (il nome è nel tooltip) e titolo a larghezza fissa che scorre col mouse.
- «Velocità di studio per le stime», da 15 a 600 parole al minuto; «Fine verso» dice «domani» o la data quando serve.
- Rifare la scaletta azzera bussola e stati delle unità, che restano nella versione di prima; Estendi li tiene, a meno che un'unità di prima cambi numero o titolo o sparisca.
- Domande mirate: non rimandano più a un testo che lo studente non vede e sono più specifiche.
- Guida: la Bussola ha una pagina sua, con un esempio.

### Correzioni
- Bussola: mirini e bordo della sessione leggibili al buio; niente sessioni fatte solo di unità ignorate; le sessioni chiuse subito senza tempo non entrano nella cronologia, quelle chiuse prima della fine restano con il loro tempo; un'unità rimessa «Da imparare» riapre la sessione se la pausa non è iniziata; tempi sotto il minuto in secondi.

## 4.3.15b4 — 2026-12-28

### Novità
- Studio, pagina delle previsioni: fissa la prossima sessione di studio con due clic sui mirini (inizio e fine), oppure con «Sessione da ~45 min». Ogni unità mostra la stima di lettura, presa dalla velocità impostata o dal tuo ritmo.
- In fondo alla sessione c'è la pausa. Quando tutte le unità della sessione hanno uno stato, l'icona delle previsioni diventa gialla: puoi metterti alla prova sulla sessione, avviare la pausa con il conto alla rovescia o toglierla. A fine pausa RT suona e manda un messaggio su Telegram.
- Quando la lezione è tutta appresa, l'icona delle previsioni diventa verde finché non apri il riepilogo con sessioni, tempi, pause e previsioni.
- Impostazioni › Aspetto e lettura › Sessioni e pause: velocità di lettura, durata della sessione veloce, pausa di base, suono e Telegram a fine pausa.
- Lettura veloce: in pausa un blocco di testo compatto con righe tutte della stessa larghezza e la parola al centro; con la rotella o il dito si scorre tutta l'unità e un clic su una parola riparte da lì. «Righe sopra e sotto» è uno slider.
- Pagina della lezione: A apre e chiude Arricchimento. In Studio, B apre e chiude le previsioni.

### Modifiche
- La pagina delle previsioni si apre quando tutte le unità della lezione sono ancora «Da imparare», anche se la lezione è già stata aperta.
- Lettura veloce: tolta la scelta dell'allineamento in pausa.

### Correzioni
- Una copia di prova dell'app non ferma più e non riscrive i servizi in background dell'RT già installato.
- Mac: se la chiave nel portachiavi c'è ma in quel momento non si legge, RT non la sostituisce più con una vecchia (chiavi salvate illeggibili).

## 4.3.15b3 — 2026-12-27

### Novità
- Studio: una prima pagina con i titoli delle unità dove scrivi o dici cosa ti aspetti da ognuna; RT confronta la previsione con il testo e dà copertura, correttezza e attinenza. Si apre da sola nelle lezioni non ancora cominciate (Impostazioni › Inizia dalle previsioni).
- «Ora dillo tu» a fine unità, da accendere in Impostazioni › Aspetto e lettura.
- Lettura veloce: in pausa righe sfumate sopra e sotto la parola; si regolano righe, righe nitide, margini e allineamento.
- Pagina della lezione: S, D, I e V aprono Studio, Domande, Dettagli e Verifica.

### Modifiche
- Lettura veloce: tolto il riquadro «Contesto».
- Domande mirate: RT salva la risposta attesa e la usa per valutare; la domanda non contiene più la risposta.
- Quiz: le opzioni non suggeriscono più quella giusta.
- Le domande generate insieme non chiedono più la stessa cosa; una domanda non valida viene scartata da sola senza perdere le altre; controllo della lingua.
- Domande vaste: nel voto finale la completezza si misura sulla scaletta della lezione.

## 4.3.15b2 — 2026-12-27

### Modifiche
- Interattivi: RT controlla che le linee delle etichette arrivino sulla parte giusta del disegno e non si incrocino, e fa correggere il disegno se serve.
- Se la cartella dati viene copiata o spostata (altro computer, altro utente, ripristino), RT aggiorna da solo i percorsi delle lezioni, dopo una copia del database.

### Correzioni
- Browser per PDF e catture: Pausa, chiusura di RT o un calo di rete non fanno più ripartire il download da zero; «Riprova» riprende da dove era e l'errore di rete ha un messaggio chiaro.
- Estendi con una nota di testo: i titoli della nota diventano grassetto e non sembrano più unità in più.
- Windows: all'avvio la finestra non è più bianca, Esci non lascia errori nel registro, LibreOffice mostra i MB estratti invece di restare fermo al 99%.
- Una lezione aperta non interroga più il classificatore ogni 5 secondi.

## 4.3.15b1 — 2026-12-27

### Novità
- Rifai la lezione: con **Usa come contesto** le immagini messe nelle unità entrano nella rielaborazione (quelle senza testo vengono descritte) e si ricollocano per contenuto dopo una scaletta nuova; con **Usa come fonti** e **Tutto da capo** i documenti dell'arricchimento diventano fonti.

### Modifiche
- Aggiungi fonte e Modifica fonte come in Nuova lezione, con Inizio e Fine sull'anteprima.

## 4.3.14 — 2026-12-27

Raccoglie le beta da 4.3.14b1 a 4.3.14b9: avanzamento dello studio nei gruppi con gli stati personalizzati, arricchimento rinnovato, risposta a voce nei ripassi, temperatura per fase e prezzi automatici, sabato e domenica nel calendario.

### Novità

- **Avanzamento dello studio nei gruppi** di Lezioni: la «i» accanto alla puntina mostra lezioni finite, unità apprese, domande da fare e ultimo studio, con ripasso e prossima unità a un clic. Il riepilogo completo aggiunge ritmo e fine prevista, lezione per lezione, ripassi con le domande sbagliate da riprendere e i giorni di studio dell'ultimo anno.
- **Arricchimento rinnovato**: le idee sono di due tipi, elemento interattivo (grafico, funzione, schema, passaggi, simulazione) o immagine. Le istruzioni per il modello si scrivono solo quando premi Genera; gli elementi interattivi usano librerie incluse in RT, si controllano da soli prima di comparire e hanno zoom e schermo intero. Card delle idee più leggere, proposte nel testo solo col pannello aperto (o sempre, da Aspetto e lettura).
- **Risposta a voce nei ripassi**: microfono con onda e timer, oppure un file audio; il trascritto arriva nel campo e si corregge prima di Rispondi.
- **Temperatura per fase** e **prezzi automatici per OpenRouter** in Impostazioni → Modelli e connessioni; il costo di ogni chiamata è quello reale addebitato.
- **Sabato e domenica nel calendario**: in Impostazioni → Materie e calendario → Giorni nel calendario scegli i giorni mostrati (di partenza da lunedì a venerdì). Un giorno nascosto tiene il suo orario.
- **Più unità insieme nello Studio**: Shift+← → o Shift+clic selezionano più unità; S ne cambia lo stato insieme, ⌘K copia le keywords di tutte.
- **Unità sotto le immagini** in Media della lezione: clic per andare al punto del testo, doppio clic per spostarla, × per toglierla, + per aggiungerla a un'altra unità.
- **Lettura veloce che parte subito**: dallo Studio, selezionando una parola e premendo L, la lettura veloce parte da lì senza premere Spazio (con il timer scelto). Si può spegnere dalle Impostazioni.
- **Stati personalizzati nei grafici di avanzamento**, ognuno col suo colore e nome; con «Considera come appresa» uno stato tuo conta come appreso.
- **Copia immagine** col tasto destro nello Studio e nel visore, a piena risoluzione.
- **Modelli consigliati** aggiornati da una lista in rete, separata per fase; **modello decisionale facoltativo** nella configurazione guidata.
- **Installazione su Mac più chiara**: nel .dmg c'è il file «Se RT non si apre».

### Modifiche

- Dettagli: fasi con pallino di stato e tre icone (Rifai, Rifai con opzioni, Segna come valida); un solo «Rifai la lezione…» per scegliere cosa rifare e aggiungere documenti; «Rifai con opzioni…» dice quante unità rifà e rifà sempre quelle scelte.
- Impostazioni → Modelli e connessioni: menu dei modelli come nella configurazione guidata (prezzo, Consigliato, temperatura), righe delle fasi compatte con Prova a icona (anche per Arricchitore, Visualizzazione e Controllo visivo), «Nuova connessione» una volta sola.
- Aggiornamento delle fonti: gli errori di rete vengono ritentati da soli, anche durante la scaletta; se l'aggiornamento si ferma, «Riprendi» rifà solo le unità mancanti.
- Modifica del testo più tranquilla: lo stato del salvataggio è una piccola icona fissa nella barra in alto e il cursore resta dove sei.
- Dettagli della selezione in due schede, Studio e Lavorazione e costi.
- La graffetta degli allegati sta subito dopo il timecode, nella Lezione e nello Studio.
- Ripassi: Commenta e Salta diventano icone. Studio: la barra «punti da verificare» si chiude con la X.
- Collocazione delle immagini più precisa; timbro «Rielaborato con RT» nel PDF; Novità mostra le versioni stabili e solo le beta della versione in prova.
- Con la rete lenta, cambiando pagina compare «Carico…».

### Correzioni

- Su Windows la finestra non resta più bloccata su «Carico…» o sulla pagina di accesso dopo un aggiornamento, non compare più la console di node e il browser per i PDF riparte da solo se il download si interrompe e la sua percentuale sale con continuità (il vecchio resta finché il nuovo non c'è); formule con \mathrm o \beta senza barra rovesciata di nuovo giuste, anche nelle lezioni salvate; una lezione estesa con una nota di testo si può di nuovo modificare; costo stimato a lezione di nuovo visibile; un nome di modello scritto a metà non si salva più; Pausa nei download dei componenti funziona anche con la rete ferma; su Windows il convertitore delle presentazioni non fallisce più con «Accesso negato»; Verifica: citazioni con refusi ritrovate e correzione proposta per «Possibile errore del docente»; Estendi sulla lezione di esempio funziona; messaggi di rete e di aggiornamento interrotto leggibili; modalità zen senza spazio vuoto in fondo; RT parte anche con impostazioni di una versione più nuova; altre piccole correzioni.

## 4.3.14b9 — 2026-12-27

### Novità
- Dettagli: le fasi hanno un pallino di stato e tre icone, Rifai, Rifai con opzioni e Segna come valida. Un solo «Rifai la lezione…» permette di scegliere cosa rifare e di aggiungere documenti.

### Modifiche
- «Rifai con opzioni…» dice quante unità rifà e rifà sempre le unità scelte, anche se già valide. Se una lavorazione non rifà niente, il job lo dice.
- Dettagli: Copia argomenti, Classificatore, Messaggi salvati e Copia log diventano icone.

### Correzioni
- Windows: RT non resta più fermo sulla pagina di accesso dopo un aggiornamento, se una connessione si chiudeva proprio mentre partiva.
- «Controlla ora» con la rete instabile riprova e, se non riesce, dice che il controllo non è riuscito invece di «RT è aggiornato».

## 4.3.14b8 — 2026-12-26

### Correzioni
- Componenti: la percentuale del download del browser per i PDF sale con continuità invece che a scatti del 10%, con dimensione e velocità giuste; dopo un aggiornamento il browser vecchio resta finché il nuovo non è scaricato.
- Editor: una lezione estesa con una nota di testo si può di nuovo modificare e salvare.

## 4.3.14b7 — 2026-12-26

### Novità
- Studio: con una parola selezionata, L o il bottone della lettura veloce la fanno partire subito da quella parola, dopo il conto alla rovescia scelto. Si spegne in Impostazioni → Aspetto e lettura → Lettura veloce.
- Stati delle unità: **Considera come appresa** fa contare uno stato tuo come appreso nell'avanzamento; colore e icona si scelgono da un pannellino aperto dall'icona dello stato.

### Correzioni
- Studio: gli stati personalizzati hanno il loro colore e nome negli anelli, nelle barre e nella legenda dei pannelli di avanzamento e della selezione multipla, senza contarli come «in apprendimento»; la legenda scorre su una riga.
- Formule: comandi come \mathrm o \beta rimasti senza barra rovesciata si vedono di nuovo giusti, anche nelle lezioni già salvate.
- Windows: il download del browser per i PDF rimasto «non riuscito (codice 4294967295)» dopo una chiusura forzata riparte da solo.
- Dettagli della lezione d'esempio: il menu Materia mostra «Esempio» invece della prima materia dell'elenco.

## 4.3.14b6 — 2026-12-26

### Novità
- **Sabato e domenica nel calendario**: in Impostazioni → Materie e calendario → Giorni nel calendario scegli i giorni mostrati (di partenza da lunedì a venerdì). Un giorno nascosto tiene il suo orario e ricompare riaccendendolo.
- Con la rete lenta, cambiando pagina compare in alto «Carico…» se la pagina nuova tarda ad arrivare.
- Impostazioni → Modelli per fase: **Prova** anche per Arricchitore, Visualizzazione e Controllo visivo.

### Modifiche
- «Nuova connessione» compare una volta sola: il pulsante in fondo alle connessioni apre il modulo al suo posto.
- Le spiegazioni di «Modelli per fase» e «Avanzate» sono nella «i» accanto al titolo.
- Aggiornamento delle fonti interrotto: «N di M unità già fatte» conta solo le unità di questo aggiornamento, e il ritentativo per rete instabile continua il contatore.
- Scaletta: se la rete cade anche dopo i ritentativi rapidi, RT aspetta 20 secondi e ritenta una volta.

### Correzioni
- Modelli per fase: un nome di modello scritto a metà non si salva più uscendo dal campo; torna il modello salvato.
- Estendi sulla lezione di esempio non fallisce più con «Una fonte rimossa svuota un'unità».
- Aggiornamento interrotto: il messaggio è leggibile, compare una volta sola e senza «Riprova» accanto a «Riprendi».
- Gli errori di rete dicono che la connessione si è interrotta, senza il dettaglio tecnico.
- Menu dei modelli: non si vedono più due voci selezionate insieme.
- Ripassi: le domande in attesa della Verifica si contano come nel pannello Domande; con sbagliate non ancora ripassabili il pulsante resta, spento, con il motivo.
- Modalità zen: entrando dalla lettura normale non resta più spazio vuoto in fondo alla pagina con margini zen più larghi.
- Windows: scaricando il browser per i PDF non si apre più una finestra nera di node accanto a RT.
- Windows: dopo un aggiornamento la finestra di RT non resta più bloccata su «Carico…» («Non risponde»).
- Componenti: se RT viene chiuso mentre scarica il browser per i PDF, il download riparte da solo al prossimo avvio invece di restare in errore.

## 4.3.14b5 — 2026-12-25

### Modifiche
- Impostazioni → Modelli e connessioni: menu dei modelli come nella configurazione guidata (prezzo, Consigliato, temperatura) e righe delle fasi più compatte, con Prova a icona.
- Aggiornamento delle fonti: gli errori di rete brevi vengono ritentati da soli; se l'aggiornamento si ferma, «Riprendi» rifà solo le unità mancanti.
- Editor della Lezione: la graffetta sta subito dopo il timecode, le scorciatoie dell'unità dopo la graffetta.

### Correzioni
- Avanzamento studio: «Ripassa le sbagliate» non propone più domande in attesa della Verifica; nel ripasso mirato il contatore scende e alla fine compare «Hai ripassato tutte le sbagliate».
- Avanzamento studio: i Ripassi dicono «X corrette · Y sbagliate su Z domande», con i singolari giusti.
- Impostazioni → Modelli per fase: il costo stimato a lezione compare di nuovo (diceva sempre «stima non disponibile»).
- Rete debole (telefono): durante il ricaricamento automatico resta «Carico…» e, se la pagina non arriva, un messaggio chiaro con Riprova al posto di errori tecnici.

## 4.3.14b4 — 2026-12-25

### Novità
- **Avanzamento dello studio nei gruppi** di Lezioni: la «i» accanto alla puntina mostra lezioni finite, unità apprese, domande da fare e ultimo studio, con ripasso e prossima unità a un clic. Il riepilogo completo aggiunge ritmo e fine prevista, lezione per lezione, ripassi con le domande sbagliate da riprendere e i giorni di studio dell'ultimo anno.
- **Temperatura per fase** in Impostazioni → Modelli e connessioni: termometro nel campo Modello. Senza scelta RT usa un valore consigliato per fase (0.3 per scaletta e rielaborazione) invece dell'1.0 di OpenRouter; spento per i modelli che non la usano.
- **Prezzi automatici per OpenRouter** in Modelli e costi (in grigio); il costo di ogni chiamata è quello reale addebitato.
- **Zoom e schermo intero negli elementi interattivi** dell'arricchimento: riduci, ingrandisci, adatta alla larghezza; il visore delle immagini occupa tutta la finestra.

### Modifiche
- Dettagli della selezione in due schede, Studio e Lavorazione e costi; le azioni hanno icona e scritta.
- Nella pagina Lezione la graffetta degli allegati sta a destra del timecode, come nello Studio.
- Studio: la barra «punti da verificare» si chiude con la X; i pallini sulle unità restano e la barra torna solo se compaiono nuovi punti.
- Costi della lezione: nomi in italiano anche per prefiltro della verifica, fedeltà al trascritto, classificatore e rilevanza.
- Route avanzate: una route secondaria salvata si elimina col cestino.

### Correzioni
- Arricchimento all'import: parte anche col modello decisionale spento, i testi lunghi dell'esploratore vengono accorciati invece di fallire e un'unità che fallisce non blocca le altre; l'interruttore della Nuova lezione è acceso se la modalità è automatica.
- Verifica: per «Possibile errore del docente» resta la correzione proposta, modificabile e applicabile con ✓ (vale per le verifiche nuove o rifatte).
- Verifica: una citazione con un refuso del modello viene ritrovata nel testo invece di risultare orfana.
- Lezioni: in modalità selezione restano visibili il pallino di stato e l'anello delle unità studiate.

## 4.3.14b3 — 2026-12-24

### Novità
- **Risposta a voce nei ripassi**: si fa nella riga sotto il campo. Il microfono registra e mostra un'onda col timer, oppure si carica un file audio; il trascritto arriva nel campo e si corregge prima di Rispondi. Il trascritto va dove si trova il cursore e si può caricare un audio anche mentre si registra.

### Modifiche
- Ripassi: Commenta e Salta diventano icone, la domanda non è più giustificata.
- Arricchimento: le proposte nel testo compaiono solo col pannello Arricchimento aperto; «Sempre» in Aspetto e lettura › Proposte nel testo.
- Arricchimento: schemi interattivi disegnati da un motore di impaginazione incluso in RT, con il testo misurato e un controllo che non ci siano sovrapposizioni; il Controllo visivo è spento di default.

### Correzioni
- Trascrizione con errori chiari (motore non pronto, file troppo grande, formato non supportato), anche nella chat dello Studio.

## 4.3.14b2 — 2026-12-23

### Novità

- **Arricchimento rinnovato**: le idee sono di due tipi, elemento interattivo (grafico, funzione, schema, passaggi, simulazione) o immagine. Le istruzioni per il modello si scrivono solo quando premi Genera, gli elementi interattivi usano librerie incluse in RT (formule, grafici, geometria) e si controllano da soli prima di comparire.
- **Card delle idee più leggere**: righe compatte nel pannello e, in fondo alle unità, un segnaposto o una riga a scelta in Aspetto e lettura.
- **Unità sotto le immagini** in Media della lezione: clic per andare al punto del testo, doppio clic per spostarla, × per toglierla, + per aggiungerla a un'altra unità.
- **Copia immagine** col tasto destro nello Studio e nel visore, a piena risoluzione.
- **Modelli consigliati** aggiornati da una lista in rete, separata per fase; Generazione immagini mostra solo modelli che creano immagini.
- **Modello decisionale nella configurazione guidata**, facoltativo.

### Modifiche

- Collocazione delle immagini più precisa, con un avviso se le pagine di una fonte sembrano di un'altra lezione.
- Nello Studio il minuto della registrazione sta prima della graffetta; gli allegati delle sezioni si vedono anche nelle loro unità.
- Librerie aggiornate per gli avvisi di sicurezza.

### Correzioni

- **Pausa** nei download dei componenti funziona subito anche con la rete ferma, anche su Windows.
- Su Windows il convertitore delle presentazioni non fallisce più con «Accesso negato» dopo l'installazione.
- Senza modello decisionale, o se il modello rifiuta, niente errori tecnici.
- La riga di aggiornamento della lezione non mostra più «Estendi» al posto di «Ricostruisci».

## 4.3.14b1 — 2026-12-21

### Novità

- **Più unità insieme nello Studio**: Shift+← → o Shift+clic sulla barra delle unità selezionano più unità; S ne cambia lo stato insieme (il primo S le rende uguali all'unità di partenza), ⌘K copia le keywords di tutte senza doppioni, ⌥⌘C le copia in Markdown.
- **Installazione su Mac più chiara**: nel .dmg c'è il file «Se RT non si apre» con i passaggi di Apri comunque e il comando per il Terminale.

### Modifiche

- **Modifica del testo più tranquilla**: lo stato del salvataggio è una piccola icona fissa nella barra in alto, al posto delle scritte sopra il testo che spostavano l'editor; il cursore resta dove sei dopo il salvataggio; il documento finale si aggiorna una volta quando smetti di scrivere, e «Aggiornamento documento» non riempie più Lavorazioni.
- **Novità nell'app**: mostra le versioni stabili e solo le beta della versione in prova.
- **Timbro nel PDF**: «Rielaborato con RT» in alto a destra, allineato al QR.

### Correzioni

- RT parte anche se la configurazione contiene impostazioni di una versione più nuova: le ignora con un avviso nel registro.
- Un'altra app sulla stessa porta non viene più scambiata per RT.

## 4.3.13 — 2026-12-19

Raccoglie le beta da 4.3.13b1 a 4.3.13b8 e le ultime novità: Guida riscritta in una finestra a parte, domande vaste rinnovate, modalità zen migliorata, accesso più semplice dagli altri dispositivi.

### Novità

- **Guida riscritta e in una finestra a parte**: pagine organizzate per schermata, brevi e con i passaggi in ordine, con le icone vere dei pulsanti; sul computer si apre in una piccola finestra separata (da Impostazioni, F1 o menu Aiuto) e le tabelle si aprono nel visualizzatore.
- **Domande vaste rinnovate**: la domanda è quella d'esame, i punti da toccare stanno in un riquadro a scomparsa; RT mostra i punti mancanti e gli errori, ti fa completare la risposta fino a tre giri e dà un voto in trentesimi con il commento.
- **Modalità zen migliorata**: stato dell'unità sempre visibile, margini regolabili, sfocatura completa; la finestra si restringe fino a 480 px per affiancarla a un'altra app.
- **Lettura veloce**: tornando al testo ritrovi l'ultima parola letta, centrata ed evidenziata per un attimo.
- **Archivio delle fonti nella barra laterale**, con durata e ascolto degli audio, «Continua da pag. N» e pannelli separati; i file trascinati su una lezione diventano sue fonti.
- **Lezione di esempio rinnovata**: un giro guidato di RT in otto unità, che si può ricreare da Impostazioni › Info e aggiornamenti.
- **Bug e feedback**: per un bug RT salva un .zip anonimo con i registri e apre il modulo già compilato; per un'idea apre direttamente il modulo. Il supporto è su Discord.
- **Supporta RT**: il piccolo logo con QR nei PDF che condividi, l'aiuto agli altri studenti su Discord o una donazione con Ko-fi.
- **«Salva registri»** nelle Avanzate e pacchetto **«Debug (senza media)»** nel menu Esporta della lezione, senza chiavi né token.

### Modifiche

- **Accesso più semplice**: nella finestra dell'app non serve più uscire o inserire token, e se la sessione scade RT rientra da solo; dal telefono si entra inquadrando un nuovo QR. «Rigenera token» diventa «Scollega gli altri dispositivi» e il token per gli script non cambia.
- **Un nome per ogni cosa**: Verifica, Scaletta, Rielaborazione, Ripasso, Lavorazioni e segnalazioni ovunque nell'app e nella Guida.
- **Testi più chiari**: tolte le promesse non mantenute, consigli senza comandi da terminale, costi in formato italiano; domande con testo giustificato e titolo della lezione nel ripasso con più lezioni.
- **Registri più compatti** e con i parametri sensibili oscurati.

### Correzioni

- Tipi di domanda personalizzati visibili anche su una singola unità e modalità mista con pool vuoto; canale degli aggiornamenti corretto in Info; errore visibile su Data e ora non valide; avviso prima di cancellare gli originali WAV e FLAC; link della Guida leggibili in tema chiaro; il pannello laterale non copre più barra, testo e player nelle finestre medie; altre piccole correzioni.

## 4.3.13b8 — 2026-12-19

### Novità

- **Archivio delle fonti**: durata e ascolto degli audio, «Continua da pag. N» e pannelli separati.

### Modifiche

- **Supporto solo su Discord**: tolto il gruppo Telegram; in Bug e feedback c'è il server Discord con il codice QR.

### Correzioni

- **Guida**: i link sono di nuovo ben leggibili in tema chiaro.

## 4.3.13b7 — 2026-12-19

### Novità

- **Archivio delle fonti nella barra laterale**: si apre dalla nuova voce sotto Calendario.
- **File trascinati sulla lezione**: diventano fonti di quella lezione invece di aprire Nuova lezione.

### Modifiche

- **Un nome per ogni cosa**: Verifica, Scaletta, Rielaborazione, Ripasso, Lavorazioni e segnalazioni ovunque nell'app e nella Guida.
- **Testi più chiari**: tolte le promesse non mantenute (Telegram manda solo avvisi), consigli senza comandi da terminale, costi in formato italiano.

### Correzioni

- Canale degli aggiornamenti corretto in Info, velo di trascinamento solo per i file accettati, errore visibile su Data e ora non valide, avviso prima di cancellare gli originali WAV e FLAC, pallino «Da verificare» in ambra e altre piccole correzioni.

## 4.3.13b6 — 2026-12-19

### Modifiche

- **Guida riscritta**: pagine organizzate per schermata di RT, più brevi e con i passaggi in ordine; le tabelle si aprono nel visualizzatore.

## 4.3.13b5 — 2026-12-18

### Novità

- **Guida in una finestra a parte**: sul computer la Guida si apre in una piccola finestra separata, così puoi leggerla mentre usi RT. Se è già aperta, viene portata davanti sulla pagina chiesta (da Impostazioni, F1 o menu Aiuto).

## 4.3.13b4 — 2026-12-17

### Novità

- **Stato dell'unità sempre visibile in modalità zen**: l'icona dello stato resta visibile anche quando la barra in alto è nascosta (disattivabile nelle Impostazioni zen).
- **Margini regolabili in modalità zen**: nelle Impostazioni zen è possibile regolare i margini laterali del testo tra 0% e 35% per lato oppure lasciarli automatici.
- **Finestra ridimensionabile più stretta**: la finestra di RT può ora essere ristretta fino a 480 px di larghezza (ad esempio per affiancarla a un'altra app), passando automaticamente ai pannelli sovrapposti e alla vista giornaliera del calendario dove lo spazio non basta.

### Correzioni

- **Sfocatura completa in modalità zen e lettura veloce**: lo sfondo sfocato delle finestre copre ora anche il margine sinistro dove la barra laterale è nascosta.

## 4.3.13b3 — 2026-12-15

### Novità

- **Bug e feedback**: nuova voce nelle Impostazioni, sotto Guida. Per un bug RT salva un file .zip anonimo con i registri delle ultime ore (senza chiavi, nomi, titoli delle lezioni, immagini o audio) e apre il modulo di segnalazione già compilato con versione e sistema; per un'idea apre direttamente il modulo.
- **Supporta RT in tre modi**: lasciare il piccolo logo con QR nei PDF che condividi, aiutare altri studenti nei gruppi Telegram e Discord, oppure donare con Ko-fi.

### Modifiche

- **Guida**: nuove pagine su come segnalare un problema e su come supportare RT; la pagina sulla privacy spiega cosa contiene una segnalazione.

## 4.3.13b2 — 2026-12-14

### Novità

- **Domande vaste rinnovate**: la domanda è quella d'esame, senza scaletta; i punti da toccare stanno in un riquadro a scomparsa. Se la risposta salta qualche punto, RT mostra quali mancano e gli eventuali errori e ti fa completare la risposta (fino a tre giri), poi dà un voto in trentesimi con il commento. Le vaste già generate vengono convertite da sole.

### Modifiche

- **Domande più leggibili**: testo giustificato e, nel ripasso con più lezioni, il titolo della lezione accanto alle unità.

## 4.3.13b1 — 2026-12-10

### Novità

- **«Salva registri» nelle impostazioni Avanzate**: salva in un file le ultime 12 ore dei registri con le informazioni di sistema (versione, canale, stato dei componenti, motore di trascrizione, connessioni e fasi configurate), senza chiavi né token.
- **Pacchetto «Debug (senza media)» per le lezioni**: dal menu Esporta della lezione puoi scaricare un archivio testuale con metadati, trascrizione, scaletta, unità, documento, stato della pipeline, registri, storico dei job, chiamate LLM, elenco delle fonti (senza contenuto) e domande di recall, con segreti mascherati.

### Modifiche

- **Registri di accesso più compatti**: le raffiche ripetitive sullo stesso percorso vengono riassunte in una sola riga al minuto nei log.

### Correzioni

- **Domande personalizzate e modalità mista**: i tipi di domanda personalizzati compaiono ora anche filtrando o ripassando una singola unità, e la modalità mista permette di generare domande quando il pool è vuoto.
- **Scrittura atomica nei file di registro**: le aggiunte parallele ai file su database e su disco non si sovrascrivono né perdono righe.
- **Avanzamento delle immagini in tempo reale**: il monitor mostra l'indice effettivo (`i/N`) durante la descrizione delle immagini.
- **Parametri sensibili nei registri HTTP**: valori di `code`, `token` e `key` nelle query URL registrate nei log di accesso vengono oscurati.
- **Avvio più leggero dell'interfaccia web**: migliorato il caricamento iniziale del bundle separando i dialoghi secondari.

## 4.3.12 — 2026-12-09

Raccoglie le beta da 4.3.12b1 a 4.3.12b6 e le ultime novità: domande ripensate, Archivio e nuova lezione rifatti, connessioni più ordinate.

### Novità

- **Domande più utili e mirate alla lezione**: i prompt verificano ciò che il docente ha spiegato, con più comprensione e meno frasi letterali; le opzioni dei quiz hanno lunghezza simile e vengono mescolate da RT, e nel ripasso l'ordine è mescolato evitando la stessa unità di seguito.
- **Pannello Domande rinnovato**: allargabile, con riepilogo per tipo, punteggi ed esito, filtri per stato, esito e unità, selezione multipla e azioni in blocco; si sceglie su quali unità generare e la soglia della risposta corretta si regola in **Impostazioni › Domande**.
- **Tipi di domanda personalizzati più semplici**: RT aggiunge da solo le regole fisse e il formato della risposta, così un tipo nuovo si scrive in poche righe; per ogni tipo si sceglie se creare varianti (no, dopo la risposta o subito) e quante.
- **Connessioni più ordinate**: ogni connessione si apre a richiesta, con chiavi e «Modelli e costi» in sezioni comprimibili; connessioni, chiavi e modelli si eliminano direttamente e si può aggiungere un'altra chiave a una connessione esistente.
- **Archivio riorganizzato** con miniature vere, raggruppamento per lezione o per tipo e vista Foto; **allegati della nuova lezione** con anteprima, selezione multipla, nota per ogni file e un commento libero per l'IA.
- **Avanzamento per processo**: trascrizione, scaletta, rielaborazione e revisione hanno ciascuna la sua barra.
- **Componenti pronti da subito**: all'avvio RT scarica da solo motore di trascrizione, browser e convertitore delle presentazioni.
- **Menu a scomparsa con un clic** in Calendario, Studio e «Aggiorna», che si chiudono solo con la spunta.
- **Avviso fonti nuove chiudibile** e **sezione Novità comprimibile** in Impostazioni › Info e aggiornamenti.
- **Meno spazio occupato** e **più utenti dello stesso Mac** (se la porta 8765 è occupata da un altro utente RT ne sceglie un'altra).

### Modifiche

- Tolto il campo «Fino a» dalla generazione delle domande; il rifornimento automatico è spento di predefinito (si attiva in **Impostazioni › Domande**).
- I campi delle chiavi API nascondono il testo, con un pulsante per mostrarlo.
- Tolta la ricerca web di immagini: RT usa solo i materiali che gli dai.

### Correzioni

- Una chiave API nuova vale subito, senza riavviare RT.
- Generando domande su alcune unità, il classificatore lavora solo su quelle.
- Su Windows, dopo un aggiornamento la finestra di RT torna in primo piano.
- Il menu «Modifica orario» del Calendario non si riapre più da solo.
- Mac: la password del portachiavi non viene più chiesta a ogni aggiornamento.
- Didascalie delle immagini non più tagliate, PDF senza cornice nera con il tema scuro.
- Le richieste audio interrotte non riempiono più i registri di errori.

## 4.3.12b6 — 2026-12-08

### Correzioni

- **Pannello Domande**: «Segna come posta» ora conta la domanda come posta (il ripasso ripropone solo quelle mostrate senza risposta); «Da porre» include anche le domande mostrate ma non risposte e i conteggi coincidono con l'elenco; la tabella larga non scorre più in orizzontale (punteggi sotto l'esito, unità in fondo); i tipi senza domande non compaiono più; i menu restano dentro il pannello.

## 4.3.12b5 — 2026-12-08

### Novità

- **Domande più mirate alla lezione**: i prompt di generazione dei quiz, delle domande mirate e delle vaste verificano ciò che il docente ha spiegato nell'unità, alternando ricordo diretto e comprensione; le opzioni dei quiz possono arrivare fino a 200 caratteri (domande fino a 600) e vengono sempre mescolate da RT prima di salvarle.
- **Ordine mescolato nel ripasso**: le domande vengono proposte in ordine casuale evitando, se possibile, la stessa unità appena vista (gli ordini «alternato», «sequenziale» e «casuale» restano comunque disponibili).
- **Scelta delle unità per generare domande**: nel pannello Domande, sotto «Genera altre domande», puoi generare su tutta la lezione oppure scegliere un insieme di unità tramite la striscia interattiva o l'elenco per sezioni; per i tipi personalizzati le unità scelte arrivano insieme al modello.
- **Pannello Domande rinnovato**: il pannello si può allargare trascinando il bordo (con vista a tabella e filtri laterali oltre i 700 px), mostra barra di riepilogo per tipo, punteggi ed esito su ogni domanda, filtri per stato, esito e unità, selezione multipla (con scorciatoie da menu, casella per unità e `Maiusc` + clic) e azioni in blocco tra cui «Segna da porre», «Segna come poste», «Elimina» e «Ripassa solo queste».
- **Soglia risposta corretta**: in **Impostazioni › Domande** puoi regolare la soglia percentuale (predefinita 85%) usata per classificare le domande aperte come corrette o sbagliate nell'elenco e nel ripasso delle sbagliate.
- **Cache dei prompt delle domande**: le regole e il contesto della lezione vengono messi in cache tra le unità dello stesso tipo durante la generazione.
- **Menu a scomparsa con un clic**: in Calendario, Studio e «Aggiorna» il menu si apre col clic e si chiude solo con la spunta, così un doppio clic non avvia mai un'azione per sbaglio; i suggerimenti di evidenziatore, gomma e stato mostrano di nuovo le scorciatoie.

### Modifiche

- **Nessun numero di domande da scegliere**: tolto il campo «Fino a» dai moduli di generazione (RT genera su tutte le unità richieste; per i tipi personalizzati con varianti crea un lotto di 3 varianti per tipo già salvato).
- **Rifornimento automatico opzionale**: ora è spento di predefinito e può essere attivato in **Impostazioni › Domande** («Rifornisci il pool automaticamente»). Quando è attivo, non avvia rifornimenti duplicati né durante il ripasso di una singola unità.

## 4.3.12b4 — 2026-12-07

### Novità

- **Avanzamento per processo**: trascrizione, scaletta, rielaborazione e revisione hanno ciascuna la sua barra, e le spunte delle unità compaiono solo quando l'unità è davvero finita.
- **Materiali non collocati in Arricchimento**: filtro per pagine nel testo o da collocare, raggruppamento per sezione o per file, e le foto in sequenza (per esempio da WhatsApp) vengono collocate accanto alle vicine.
- **Più utenti dello stesso Mac**: se la porta 8765 è dell'RT di un altro utente, RT ne sceglie un'altra.
- **Meno spazio occupato**: «Esporta tutto» non lascia più una copia dei media nei backup, i backup locali vecchi vengono sfoltiti e «Alleggerisci» toglie le registrazioni grezze già unite e converte le immagini PNG in WebP.
- **Copia log** più leggibile: riepilogo in cima, ora locale e registri ruotati oltre 10 MB.

### Correzioni

- Mac: la password del portachiavi non viene più chiesta a ogni aggiornamento (al massimo una volta, al primo avvio di questa versione).
- Didascalie delle immagini non più tagliate a 90 caratteri.
- PDF senza cornice nera con il tema scuro.
- Nuova lezione: la finestra si chiude solo con la X.

## 4.3.12b3 — 2026-12-03

### Novità

- **Nuova lezione**: barra delle opzioni con didascalie, vista a pagina singola degli allegati e guida predefinita in base alla gerarchia; l'affidabilità delle fonti ha icone a scudo anche sulle miniature.
- **Copia log**: in Dettagli della lezione e in **Impostazioni › Avanzate** («Copia registri») un pulsante copia negli appunti i registri utili per segnalare un problema, con chiavi e password nascoste.

### Modifiche

- Tolta la ricerca web di immagini (SearXNG): RT usa solo i materiali che gli dai.

### Correzioni

- Convertitore delle presentazioni: il download non si blocca più con «Verifica SHA256 non riuscita» quando LibreOffice ripubblica il file. RT legge l'hash ufficiale, usa l'archivio se la versione non è più in stable e su Mac controlla la firma di The Document Foundation.
- Scaletta: i segnaposto «Registrazione N» ci sono anche quando le registrazioni vengono unite in un solo audio.

## 4.3.12b2 — 2026-12-02

### Novità

- **Commento per l'IA nella nuova lezione**: un testo libero (per esempio «il professore ha insistito sul capitolo 3») che RT usa per scaletta, rielaborazione e verifica; si modifica anche dopo, in Dettagli.
- **Nota per ogni allegato**: una riga per spiegare a RT cos'è un file, senza doverlo rielaborare se cambia solo la nota.
- **Scaletta più precisa con più registrazioni**: RT vede dove finisce una registrazione e inizia la successiva, o dove iniziano appunti e materiali.

## 4.3.12b1 — 2026-12-02

Prima beta della 4.3.12: Archivio rifatto, anteprime degli allegati e componenti pronti da subito.

### Novità

- **Archivio riorganizzato**: miniature vere delle pagine, raggruppamento per lezione o per tipo, sezione «Da continuare», «Usato in» e vista Foto con selezione; la ricerca trova anche i titoli delle lezioni.
- **Allegati della nuova lezione**: miniature reali, anteprima del file (immagini, testo, PDF), selezione multipla con Shift e ⌘/Ctrl, modifica di più file insieme e scelta delle pagine di inizio e fine di un PDF.
- **Componenti pronti da subito**: all'avvio RT scarica da solo, uno alla volta, motore di trascrizione, browser e convertitore delle presentazioni; il convertitore di RT ha la precedenza su PowerPoint e Keynote.

### Correzioni

- Galleria dei media: le pagine dell'Archivio sono raggruppate e non compare più «1 pagine».
- Barra degli avvisi del PDF non più trasparente sopra il player audio.

## 4.3.11 — 2026-12-02

Raccoglie le beta da 4.3.11b1 a 4.3.11b3: RT collaudato da capo su un PC Windows pulito e su un Mac pulito.

### Novità

- **Windows al livello del Mac**: icona nell'area di notifica, riapertura immediata dopo la X, nessuna finestra di console, niente barra dei menu (le sue funzioni sono in **Impostazioni › Avanzate**, disponibile anche sul Mac).
- **Avvio più rapido** con schermata iniziale che mostra la fase in corso, «Dettagli» con i tempi e «Copia diagnostica» se qualcosa non parte.
- **Schermate molto più veloci**: Domande della lezione, Ripasso e apertura della lezione (sul PC del collaudo Domande da 8,9 a 2,3 s, Ripasso da 3,4 a 1,2 s); l'elenco resta reattivo durante una trascrizione.
- **Configurazione guidata**: il motore di trascrizione si scarica dal primo passo, la verifica della chiave non fa saltare i pulsanti, il modello consigliato è segnato e viene configurato anche il classificatore delle foto.
- **Lavori non riusciti più chiari**: un errore di domande, verifica, immagini o esportazioni non fa più sembrare fallita tutta la lezione; ogni avviso ha «Chiudi» ed «Elimina» compare solo per una lezione senza contenuto.
- **IA non configurata**: le azioni che usano un modello lo dicono prima di partire, con «Configura».
- **Convertitore delle presentazioni** in una sola riga, con conversione di prova dopo il download e avviso chiudibile se le slide di una lezione non si convertono.
- **Lezione di esempio** che funziona senza configurazione e senza rete.
- **Registri utili**: api.log e worker.log con orari, richieste lente ed errori registrati.

### Correzioni

- Windows: il convertitore delle presentazioni non partiva su un PC senza Visual C++; finestre di sistema che bloccavano RT; icona fantasma nell'area di notifica; lezione che falliva dopo la scaletta con «'NoneType' object has no attribute 'flush'».
- Mac senza Rosetta: RT non chiede più di installare Rosetta.
- Foto delle lezioni che fallivano tutte con «Invalid URL 'None'» quando il classificatore non era configurato.
- Logo nitido nella barra dei menu del Mac.

## 4.3.11b3 — 2026-12-02

Terza beta della 4.3.11: seconda tornata del collaudo su Windows.

### Cambiamenti

- **Schermate più veloci**: Domande della lezione, Ripasso, apertura della lezione ed elenco lezioni non rileggono più gli stessi file a ogni domanda; durante una trascrizione l'elenco resta reattivo.
- **Avvio**: su Windows il motore di RT parte insieme alla schermata iniziale, e un database nuovo si crea in un colpo solo.
- **Niente finestre di sistema che bloccano RT**: conferme e avvisi compaiono dentro l'app; «Copia token» mostra «Copiato ✓».
- **«Esci da RT»** in Avanzate chiude anche la finestra.
- **Configurazione guidata**: «Continua» aspetta la verifica della chiave senza far saltare il pulsante; la guidata imposta anche il classificatore delle immagini; il modello consigliato è segnato come tale e la stima dei costi usa i prezzi del catalogo.
- **Meno processore**: con la finestra nascosta o ridotta a icona RT smette di aggiornare la pagina; la trascrizione usa tanti thread quanti sono i core fisici.
- **Convertitore delle presentazioni**: alla fine del download fa una vera conversione di prova (che prepara anche il primo avvio), la card mostra MB scaricati e spazio su disco, e se le slide di una lezione non si convertono compare un avviso chiudibile.
- **Avanzate**: Diagnostica con riassunto nella pagina; spiegazione quando «Apri nel browser» non è disponibile.
- **Registri**: ogni errore delle richieste finisce in api.log; le fasi salvano anche l'ora di inizio.

### Correzioni

- **Windows**: il convertitore delle presentazioni non partiva su un PC senza Visual C++ (le slide venivano lette solo come testo).
- Foto delle lezioni che fallivano tutte con «Invalid URL 'None'» quando il classificatore non era configurato.

## 4.3.11b2 — 2026-12-02

Seconda beta della 4.3.11: correzioni dal primo collaudo completo su un PC Windows.

### Cambiamenti

- **Schermata di avvio**: appena si apre RT compare l'icona con la fase in corso («Preparo i dati…», «Avvio il motore…», «Apro l'interfaccia…»); «Dettagli» mostra i tempi, e se qualcosa non parte c'è «Copia diagnostica».
- **Avvio più rapido**: il motore di RT parte subito e carica solo quello che serve; la finestra apre direttamente la pagina giusta, senza passare dalle Lezioni vuote.
- **Windows: riapertura immediata** dopo la X, dall'icona o dal menu Start.
- **Windows: niente barra dei menu**; le sue funzioni sono in **Impostazioni › Avanzate** (cartella dati, registri, diagnostica, permessi, token, Esci da RT), disponibile anche sul Mac.
- **Configurazione guidata**: il motore di trascrizione si scarica dal primo passo con l'avanzamento sempre visibile; convertitore delle presentazioni e browser compaiono come facoltativi.
- **Convertitore delle presentazioni** in una sola riga, con lo stato reale («In uso: PowerPoint», «In uso: LibreOffice», «Non scaricato»).
- **Lavori non riusciti**: un errore di domande, verifica, immagini o esportazioni non fa più sembrare fallita tutta la lezione; ogni avviso ha «Chiudi», ed «Elimina» compare solo se la lezione non ha contenuto.
- **IA non configurata**: le azioni che usano un modello lo dicono prima di partire, con «Configura» e «Annulla»; messaggi d'errore più chiari, dettagli tecnici a parte.
- **Lezione di esempio**: Studio e Ripasso funzionano senza configurazione e senza rete.
- **Registri più utili**: api.log e worker.log scritti subito e con orari, richieste lente e download dei componenti registrati.
- **Meno carico**: per default al massimo 4 lavori in parallelo.

### Correzioni

- **Windows**: nessuna finestra di console da LibreOffice e dagli altri programmi; niente icona fantasma nell'area di notifica dopo l'uscita.
- **Convertitore delle presentazioni**: dopo un errore non riscarica tutto e mostra un messaggio comprensibile con «Riprova».
- Su un'installazione nuova i dati non risultano più «migrati dalla 3.x».

## 4.3.11b1 — 2026-11-30

Prima beta della 4.3.11: correzioni dal collaudo su Windows e su un Mac pulito.

### Cambiamenti

- **Windows: icona di RT nell'area di notifica**: dopo la X RT resta acceso con la sua icona accanto all'orologio, da cui si riapre la finestra, si vedono le elaborazioni in corso e si esce da RT.
- **Senza modelli configurati** RT trascrive l'audio e legge i materiali, poi si ferma con un messaggio chiaro che porta a Impostazioni › Modelli.
- **Avanzamento delle lezioni**: la trascrizione in «Aggiunta di fonti» mostra la percentuale, e dalla pagina della lezione e dall'elenco Job si può annullare.
- **Lezioni**: la ricerca fissata con la puntina resta anche dopo aver chiuso RT.
- **Modelli e connessioni**: senza connessioni, l'avviso porta direttamente alla sezione per crearne una.

### Correzioni

- **Windows**: non si aprono più finestre di terminale durante la trascrizione e le altre lavorazioni.
- **Mac senza Rosetta**: RT non chiede più di installare Rosetta all'apertura.
- **Windows**: una lezione non fallisce più dopo la scaletta con l'errore «'NoneType' object has no attribute 'flush'».

## 4.3.10 — 2026-11-30

Raccoglie le beta da 4.3.10b1 a 4.3.10b10: RT funziona da sola senza programmi esterni (motore di trascrizione «RT», componenti scaricati quando servono), dati nella cartella di sistema, primo avvio rifatto e istruzioni dei prompt modificabili.

### Novità

- **Un solo motore di trascrizione, «RT»**: RT usa da sola la versione adatta al computer (macparakeet sui Mac con Apple Silicon, Parakeet ONNX su Windows), senza Homebrew; il motore si scarica con percentuale e il download riprende da dove si era fermato.
- **Componenti di RT** in Impostazioni › Lavorazione delle lezioni: motore di trascrizione, browser per PDF e catture, convertitore delle presentazioni (LibreOffice), con stato, dimensione, «Elimina» e un pallino sull'ingranaggio quando manca qualcosa di necessario.
- **PDF e catture con il browser già installato** (Chrome o Edge); altrimenti RT scarica una versione minima di Chromium.
- **Presentazioni senza installare nulla**: se mancano Keynote, PowerPoint e LibreOffice, al primo `.pptx` RT scarica LibreOffice come componente, con i font del Mac e sostituti per Calibri e Cambria.
- **Cartella dati nella posizione di sistema**: sul Mac ~/Library/Application Support/RT, su Windows %LOCALAPPDATA%\RT; lo spostamento è automatico all'aggiornamento, con una copia di sicurezza del database.
- **Primo avvio rifatto**: configurazione guidata in 3 passi (servizio e chiave, modello con prezzi, trascrizione) e lezione di esempio come guida rapida.
- **Istruzioni dei prompt modificabili**: in Impostazioni › Modelli si vede e si modifica il testo completo di ogni prompt, con «Ripristina».
- **Scalette più regolari**: le unità troppo lunghe vengono divise, così gli esempi svolti non si perdono nel riassunto.
- **Aggiornamenti senza popup** e «Installa e riavvia» più rapido; **icona di RT nella barra dei menu** e opzione «Avvia RT all'accesso».
- **Calendario**: più settimane insieme; **Telegram** in una schermata a parte; **Riconoscimenti** in Informazioni.

### Correzioni

- Catture delle visualizzazioni che fallivano con Chrome di sistema, documento finale doppio dopo un cambio di titolo, percentuale del download ripreso, Parakeet ONNX che non riconosceva nulla sui processori x86 meno recenti, ultima frase tagliata nella trascrizione.
- Tante piccole correzioni elencate nelle beta qui sotto.

## 4.3.10b10 — 2026-11-28

Decima beta della 4.3.10: istruzioni dei prompt modificabili e piccole correzioni ai Componenti.

### Novità

- **Istruzioni dei prompt**: in Impostazioni › Modelli si vede e si modifica il testo completo di ogni prompt (17, in gruppi), che sostituisce quello predefinito; «Ripristina» torna al predefinito e RT avvisa se il predefinito è cambiato. Prompt di recall separati per quiz, mirata, vasta e valutazioni, e domande del modello decisionale. Le vecchie aggiunte personalizzate vengono portate nel nuovo testo.

### Correzioni

- **Percentuale del download ripreso**: dopo «Riprendi» la percentuale partiva da 0% anche con gran parte del componente già scaricata; ora conta subito i dati già sul disco.
- **Componenti**: il dettaglio del motore di trascrizione non mostra più nomi tecnici interni, e lo scorrimento automatico ai Componenti non nasconde più il titolo sotto la barra in alto.

## 4.3.10b9 — 2026-11-28

Nona beta della 4.3.10: scalette con unità di lunghezza più regolare.

### Cambiamenti

- **Unità della scaletta non troppo lunghe**: RT divide da solo le unità che superano circa 1000 parole di trascrizione, nella pausa più lunga, e chiede al modello unità più brevi tenendo separati esempi ed esercitazioni. Prima un'unità molto lunga veniva riassunta e perdeva gli esempi svolti. Le scalette già approvate non cambiano.

### Correzioni

- **Documento finale doppio**: se cambiano titolo, data o materia, il documento col nome vecchio viene tolto (solo se non è stato modificato a mano) e non finisce più nell'export.

## 4.3.10b8 — 2026-11-28

Ottava beta della 4.3.10: un solo motore di trascrizione, «RT», e catture con il browser di sistema.

### Cambiamenti

- **Un solo motore di trascrizione, «RT»**: non si sceglie più tra macparakeet e Parakeet ONNX. RT usa da solo la versione adatta al computer (macparakeet sui Mac con Apple Silicon, Parakeet ONNX su Windows e altrove). Nelle Impostazioni, nella configurazione guidata e in Nuova lezione restano «RT · consigliato» e «Server personalizzato». Chi aveva già scelto un motore passa a «RT» senza fare nulla.
- **Componenti**: si vede solo il motore di trascrizione adatto al sistema; un modello scaricato prima e non più usato compare come «non più usato» e si può eliminare.
- **Riconoscimenti** in Informazioni e nella guida (Parakeet di NVIDIA, macparakeet, FluidAudio).

### Correzioni

- **Catture delle visualizzazioni con Chrome di sistema**: Chrome si chiudeva all'improvviso e le catture fallivano; ora funzionano anche senza scaricare il browser minimo.

## 4.3.10b7 — 2026-11-28

Settima beta della 4.3.10: LibreOffice come componente per le presentazioni.

### Cambiamenti

- **Presentazioni senza installare nulla**: se sul computer non c'è Keynote, PowerPoint o LibreOffice, al primo `.pptx` usato in una lezione RT avvisa e scarica LibreOffice come componente (circa 800 MB, in Impostazioni → Componenti, dove si può anche eliminare). Se c'è già un programma adatto il componente risulta «non necessario».
- **Slide più fedeli**: i font di sistema del Mac vengono usati anche da LibreOffice, con sostituti compatibili per Calibri, Cambria e Cambria Math; emoji e formule si vedono correttamente.
- **Keynote che non risponde**: se Keynote non converte entro 45 secondi (per esempio perché manca il permesso di Automazione) RT usa LibreOffice e non riprova Keynote per 7 giorni.

## 4.3.10b6 — 2026-11-28

Sesta beta della 4.3.10: PDF e catture con il browser già installato, Parakeet ONNX rifatto per Windows e macparakeet più affidabile sul Mac.

### Cambiamenti

- **Spostamento della cartella dati garantito**: la cartella dati si sposta in Application Support anche aggiornando dall'app da b1–b5 (prima veniva saltata in silenzio); l'esito dello spostamento è sempre scritto nel log.
- **PDF e catture con il browser di sistema**: se sul computer c'è Google Chrome o Microsoft Edge, RT usa quello e non serve scaricare nulla; il componente «Browser per PDF e catture» lo dice. Senza un browser adatto RT propone di scaricare una versione minima di Chromium (pallino sull'ingranaggio e sulla riga del componente), che si può scaricare anche se il browser c'è e allora viene usata al suo posto. Le vecchie copie di Chromium dell'app vengono cancellate, liberando spazio.
- **Parakeet ONNX (Windows, alternativa sul Mac)**: nuovo modello int8 più preciso scaricato dalla release stt-models-2 (con controllo SHA256, funziona anche sui processori Intel e AMD meno recenti), audio letto a blocchi e trascritto in finestre da 6 secondi con cucitura per parole. Non perde più le parti a basso volume, non ripete parole ai confini e usa molta meno memoria. Il vecchio modello e il VAD si cancellano dopo il primo download.
- **macparakeet**: RT usa sempre la propria copia verificata (5.1.0) invece di quella di Homebrew, che dopo un aggiornamento di MacParakeet poteva non funzionare più. Se la trascrizione fallisce, RT mostra il messaggio d'errore vero di macparakeet.
- **Componenti**: solo il componente del motore scelto è segnato come necessario, l'altro è indicato come alternativa che si può eliminare; «Elimina» non cancella il modello se è installata l'app MacParakeet. Il pallino sull'ingranaggio porta alla sezione Componenti ed è ben visibile anche in modalità chiara.

## 4.3.10b5 — 2026-11-27

Quinta beta della 4.3.10: sul Mac RT scarica da sola il motore di trascrizione, senza Homebrew.

### Novità

- **Motore di trascrizione per Mac** in Impostazioni › Componenti: RT scarica macparakeet 5.1.0 dalla release ufficiale (controllo dell'impronta SHA256) e il suo modello, con percentuale, pausa e ripresa. Se manca quando parte una lezione con audio, lo scarica da sola. Non serve più Homebrew; chi lo ha già installato con brew continua a usarlo.
- **Pallino sull'ingranaggio** quando manca il componente necessario per trascrivere.
- **Configurazione guidata**: la scheda Trascrizione avvia subito il download del motore consigliato, con un link per sceglierne un altro.

### Cambiamenti

- **Motore per sistema**: macparakeet consigliato sul Mac, Parakeet ONNX su Windows. Le trascrizioni non finiscono più nella cronologia di MacParakeet e la telemetria di macparakeet è spenta.
- **Browser per PDF e catture** più leggero (versione headless di Chromium); serve per l'esportazione in PDF e le catture.

## 4.3.10b4 — 2026-11-27

Quarta beta della 4.3.10: i dati di RT passano nella cartella di sistema e sul Mac torna macparakeet come motore predefinito.

### Cambiamenti

- **Cartella dati nella posizione di sistema**: sull'app Mac i dati passano da ~/.rt a ~/Library/Application Support/RT, su Windows in %LOCALAPPDATA%\RT. Lo spostamento avviene una volta sola all'avvio dopo l'aggiornamento, con una copia di sicurezza del database; se non si può fare (lavorazioni in corso, dati su un disco esterno) RT riprova al prossimo avvio. Da terminale e su Linux resta ~/.rt.
- **macparakeet torna il motore predefinito sul Mac** per le nuove installazioni: sulle lezioni vere è più preciso e circa 20 volte più veloce di Parakeet ONNX. Se macparakeet non è installato RT usa Parakeet ONNX; Windows usa sempre Parakeet ONNX.

## 4.3.10b3 — 2026-11-27

Terza beta della 4.3.10: RT trascrive da sola, senza programmi esterni, e mostra in Impostazioni i componenti che scarica.

### Novità

- **Componenti di RT** in Impostazioni › Lavorazione delle lezioni: modello di trascrizione, browser per le catture e conversione delle presentazioni, con stato, dimensione, download con percentuale, pausa e ripresa.
- **Download del modello visibile** anche nella configurazione guidata e in Nuova lezione, se una lezione con audio parte mentre il modello si sta scaricando.

### Cambiamenti

- **Parakeet ONNX è il motore di trascrizione predefinito** sulle nuove installazioni: non serve più installare altro con Homebrew. Chi ha già scelto un motore lo tiene.
- **Presentazioni .pptx**: il pannello dice con cosa vengono convertite (LibreOffice, PowerPoint, Keynote o, se mancano, Quick Look a qualità ridotta).

## 4.3.10b2 — 2026-11-27

Seconda beta della 4.3.10: aggiornamenti dentro Impostazioni senza popup, installazione che chiude subito RT e lavora dietro le quinte, servizi in background col nome di RT.

### Cambiamenti

- **Aggiornamenti senza popup**: un pallino sull'ingranaggio e su Impostazioni › Info e aggiornamenti segnala una versione nuova, il download pronto o un errore; il download mostra la barra e si può continuare a usare RT.
- **«Installa e riavvia» più rapido**: RT si chiude subito, l'aggiornamento si installa dietro le quinte e RT si riapre da sola; un download interrotto riprende da dove si era fermato.
- **Tooltip «i» e «?»**: si aprono anche col clic, non solo passandoci sopra.
- **Caricamento della lista Lezioni**: gruppi a card con barre che luccicano, come la pagina vera.
- **Icona nella barra dei menu**: all'apertura di RT riparte se era ferma, così c'è sempre mentre RT è aperta o lavora in background.

### Correzioni

- **Icona nella barra dei menu**: nella b1 non compariva mai (il servizio si riavviava ogni 10 secondi per un errore).
- **Aggiornamento di un'app installata da un altro utente del Mac**: lo dice subito, invece di fermarsi a metà.

## 4.3.10b1 — 2026-11-27

Prima beta della 4.3.10: primo avvio rifatto (configurazione guidata, lezione di esempio come guida rapida), trascrizione sul Mac senza Homebrew, icona nella barra dei menu e le correzioni del collaudo su Mac.

### Novità

- **Configurazione guidata in 3 passi**: servizio e chiave (verificata subito), modello scelto da un elenco con prezzi e stima del costo, modelli per le immagini facoltativi; schermata finale «Pronto» con la lezione di esempio o la tua prima lezione.
- **Telegram in una schermata a parte**: spiega a cosa serve e come collegarlo in due minuti, con l'ID della chat inseribile a mano se serve.
- **Trascrizione sul Mac senza Homebrew**: se macparakeet-cli non è installato RT usa Parakeet ONNX da solo; il modello si scarica la prima volta con percentuale e tempo rimanente e il download riprende da dove si era fermato.
- **Icona di RT nella barra dei menu**: mostra quando RT lavora in background, apre RT, «Esci da RT» ferma anche i servizi; nuova opzione «Avvia RT all'accesso».
- **Lezione di esempio come guida rapida**: spiega passo passo come creare e studiare la prima lezione e non lascia tracce (niente materia «ESEMPIO» nel calendario, eliminazione pulita).
- **Calendario: più settimane insieme**: clic, trascinamento, ⌘+clic e ⇧+clic nella scelta dell'intervallo, anche settimane non consecutive.
- **Modello mancante per le immagini**: l'errore spiega cosa serve e porta a Impostazioni › Modelli.

### Cambiamenti

- **Benvenuto**: riquadro centrato, senza «Non mostrare più»; la stima del costo compare solo quando è disponibile.
- **Editor**: la barra di formattazione è spenta di base; si accende da Impostazioni › Editor.
- **Calendario**: icone di modifica in ordine più naturale, la matita diventa una X a menu aperto e con l'orario vuoto si entra subito in modifica.
- **Meno consumi a riposo**: il worker controlla la coda meno spesso quando non ha lavori.
- **Immagini dei materiali in WebP**, Fonti comprimibili, pagine non collocate fuori dal testo e foto collocate per orario.
- **File salvati mostrati nel Finder** (si può disattivare).

### Correzioni

- **Lezione di esempio**: non si apriva più («Errore interno del server»).
- **Modello di una fase**: non viene più salvato a ogni lettera, solo all'uscita dal campo o con Invio.
- **Lezione vuota dopo una trascrizione fallita**: mostra l'errore con «Riprova», che rifà la trascrizione.
- **Ultima frase tagliata** nella trascrizione Parakeet ONNX.
- **Materiali «Da descrivere»** anche già letti, import di lezioni senza ora con docenti diversi, documenti Word/TXT/MD tra le fonti.
- **.dmg**: sfondo e icona del volume non si vedono più con «Mostra file nascosti».

## 4.3.9.1 — 2026-11-26

Correzione dopo la 4.3.9.

### Correzioni

- **Mac in stop durante una lavorazione**: al risveglio RT riprende il lavoro da dove era, senza rifarlo una seconda volta e senza la doppia notifica «Lezione pronta».
- **Lezione occupata**: un lavoro in attesa della stessa lezione riprova dopo qualche secondo invece di girare a vuoto.
- **Guida**: la pagina del ripasso descrive come funziona davvero la valutazione delle risposte; le chiavi API sono nell'archivio cifrato di RT.

## 4.3.9 — 2026-11-25

Raccoglie le beta da 4.3.9b1 a 4.3.9b10 e le ultime correzioni: Impostazioni ridisegnate, chat dello Studio, scaletta automatica, notifiche Telegram a scelta, modalità batch, pin delle lezioni e tante correzioni.

### Novità

- **Impostazioni ridisegnate**: gruppi più chiari, salvataggio automatico e spiegazioni nei suggerimenti; Materie e calendario in un'unica pagina.
- **Chat dello Studio**: un'unica chat laterale (tasto C) al posto di Verifica e Chiedi, con immagini, dettatura e «Messaggi salvati» per unità.
- **Scaletta automatica**: di base la lavorazione prosegue senza fermarsi sulla scaletta; puoi scegliere di attendere qualche secondo o di aspettare sempre te.
- **Notifiche Telegram a scelta**: attivi o disattivi ogni tipo (lezione pronta, verifica completata, scaletta da approvare, issue da decidere, errore) e puoi svuotare l'elenco delle ultime notifiche in RT.
- **Modalità batch**: le fasi non interattive possono usare la variante batch dei modelli OpenRouter (circa −50%, risposte entro 24 ore), anche con la finestra chiusa.
- **Verifica manuale più veloce**: le unità verificate a mano vengono controllate in parallelo.
- **Pin per categoria nelle Lezioni** ed **elenco lezioni più rapido all'avvio**.
- **Dettagli della lezione**: «Copia argomenti e keywords» copia argomenti e keywords di tutta la lezione; Classificatore e Messaggi salvati su una riga.
- **Chiusura con la X**: RT può continuare in background o chiudersi del tutto; uscendo con lavori in corso chiede conferma.
- **Permessi**: una pagina con tutti i permessi su Mac e Windows e il pulsante per aprire l'impostazione di sistema.
- **PDF**: QR del sito nel margine alto e interruttore per togliere logo e QR.
- **Immagini dei materiali**: didascalie con il titolo della slide e collocazione più pulita.
- **iPhone e Android**: icona di RT nella schermata Home e accesso via Tailscale Serve su porta dedicata.
- **Supporta RT**: una pagina per sostenere RT con una donazione su Ko-fi.
- **Guida nello stile delle Impostazioni**; Indietro torna alla pagina da cui la si apre.

### Correzioni

- **Formule**: un `$$` spaiato non rovina più il resto della lezione; le barre raddoppiate dal modello non rompono più il LaTeX.
- **Lezione eliminata e ricreata**: non dà più l'errore «Esiste già una lezione».
- **Telegram**: «Lezione pronta» arriva anche per le lezioni da appunti o da più fonti; gli errori indicano lezione, data e materia.
- **Ripasso**: si vede sempre l'ultima valutazione; l'approfondimento non suggerisce la risposta; «Non lo so» mostra cosa mancava.
- **Costo stimato**: i token di ragionamento non vengono più contati due volte.
- **File .rt dal Finder**: il doppio clic non blocca più RT; dal Finder si scelgono di nuovo anche PDF, zip e documenti.
- Tante piccole correzioni elencate nelle beta qui sotto.

## 4.3.9b10 — 2026-11-25

Beta di correzioni dopo le prove della b9.

### Correzioni

- **Telegram**: «Lezione pronta» arriva anche per le lezioni create da appunti o da più fonti, senza righe tecniche in fondo; «Lavorazione non riuscita» indica lezione, data e materia.
- **Ripasso**: con più risposte alla stessa domanda si vede sempre l'ultima valutazione.
- **Modalità batch**: le voci `:batch` compaiono nel menu dei modelli anche se il primo tentativo di scaricare l'elenco non riesce.

## 4.3.9b9 — 2026-11-24

Beta su Impostazioni ridisegnate, scaletta automatica, notifiche Telegram e ripasso.

### Novità

- **Impostazioni ridisegnate**: gruppi più chiari, salvataggio automatico, spiegazioni nei suggerimenti; Materie e calendario in un'unica pagina.
- **Scaletta automatica**: di base la lavorazione prosegue senza fermarsi sulla scaletta; in Impostazioni › Lavorazione delle lezioni puoi scegliere di attendere qualche secondo o di aspettare sempre te.
- **Notifiche Telegram a scelta**: in Impostazioni › Telegram attivi o disattivi ogni tipo di notifica (lezione pronta, verifica completata, scaletta da approvare, issue da decidere, errore).
- **Verifica completata**: quando avvii a mano la verifica di più unità, ti arriva un solo avviso alla fine.
- **Storico delle notifiche svuotabile**: un pulsante svuota l'elenco delle ultime notifiche in RT (i messaggi su Telegram restano).
- **Verifica manuale più veloce**: le unità verificate a mano vengono controllate in parallelo.

### Correzioni

- **Telegram**: torna la notifica «Lezione pronta»; la chat cambiata vale subito; gli errori indicano lezione e materia, senza testo tecnico; niente attese lunghe sui limiti di Telegram.
- **Costo stimato**: con i modelli che ragionano i token di ragionamento non vengono più contati due volte.
- **Modalità batch**: se cambi modello mentre un batch è in attesa, il risultato non va perso; i modelli `:batch` compaiono nel menu anche dopo il riavvio.
- **Preferenze**: salvarne una non cambia le altre.
- **Ripasso**: "Non lo so" sull'approfondimento mantiene la prima valutazione e mostra cosa mancava.
- **Valutazione delle risposte**: più rapida anche mentre RT prepara nuove domande.
- **Domande di approfondimento**: non suggeriscono la risposta anche nelle materie tecniche.
- **Esercizi e tipi personalizzati**: punteggi nei badge e domanda di approfondimento.
- **Commenti del ripasso**: niente più formule rotte o caratteri strani.

## 4.3.9b8 — 2026-11-24

Beta sul ripasso e sulla domanda di approfondimento.

### Novità

- **Tipi di domanda centrati**: nella sessione di ripasso i tipi di domanda in alto sono centrati orizzontalmente.

### Correzioni

- **Approfondimento nel ripasso**: dopo la seconda risposta si vedono il commento e i punteggi aggiornati.
- **Domanda di approfondimento**: non suggerisce più la risposta e il commento non la anticipa; se salti, vedi cosa mancava.
- **Prossima domanda**: subito un'animazione di caricamento invece della domanda precedente, e risposta più rapida.
- **Messaggi salvati**: l'icona dei messaggi della chat ora si vede.
- **Supporta RT**: il contorno di selezione non è più tagliato.
- **API di sola lettura**: la chiave non si vede più in chiaro nella pagina (si copia intera con Copia o Copia prompt).

## 4.3.9b7 — 2026-11-24

Beta sull'uso da iPhone e sulla convivenza con altre app su Tailscale Serve.

### Novità

- **iPhone e Android**: aggiungendo RT alla schermata Home compare l'icona di RT (non più la «R» grigia) con il nome «RT». Se l'avevi già aggiunta, toglila e aggiungila di nuovo.
- **Tailscale Serve**: comando consigliato su porta dedicata (lascia libera la 443 per altre app).
- **Accesso da un altro dispositivo**: la pagina Accesso mostra la porta di RT e il comando Tailscale da copiare.

### Correzioni

- **QR Tailscale**: il QR segue la porta attuale di Tailscale Serve.
- **Sessione dietro Tailscale Serve**: cookie di accesso sicuri (`Secure`) quando RT è aperto via Tailscale Serve.

## 4.3.9b6 — 2026-11-24

Beta di rifinitura dopo le prove della b5.

### Novità

- **Supporta RT**: il quadratino nella barra compare ogni 20 giorni d'uso (30 se lo nascondi tenendolo premuto). «Dona con Ko-fi» apre solo la pagina delle donazioni; nella pagina Supporta RT c'è anche «Ho già donato».

### Correzioni

- **Chat dello Studio**: il segnalibro di una risposta salvata ora si vede (prima era verde chiaro su verde chiaro).
- **Messaggi salvati**: l'ora di salvataggio è quella italiana, non quella UTC.
- **File .rt dal Finder**: aprendo altri pacchetti con la finestra Nuova lezione già aperta, si aggiungono a quelli già scelti.

## 4.3.9b5 — 2026-11-24

Beta di rifinitura della chat dello Studio.

### Novità

- **Messaggi salvati**: il pannello «Verifiche e domande» diventa «Messaggi salvati», una lista unica per unità senza schede. Le voci salvate prima restano.

### Correzioni

- **Chat dello Studio**: il pulsante per salvare o togliere una risposta mostra un segnalibro, pieno quando è salvata (prima sembrava un riquadro vuoto). Mentre arriva la risposta restano solo i puntini.
- **File .rt dal Finder**: aprendo altri file con la finestra Nuova lezione già aperta, la finestra mostra i nuovi file.
- **Studio**: i suggerimenti di evidenziatore e gomma dicono solo «Evidenziatore giallo» (o il colore scelto) e «Gomma».

## 4.3.9b4 — 2026-11-24

Beta con la nuova chat dello Studio, i pin delle lezioni, la modalità batch, i permessi, la chiusura dell'app e la pagina Supporta RT.

### Novità

- **Chat dello Studio**: al posto di Verifica e Chiedi c'è un'unica chat laterale (tasto C o icona della vignetta con la stellina). Puoi scrivere liberamente, incollare un passaggio da verificare, allegare immagini e dettare a voce. Le risposte si copiano o si salvano in «Verifiche e domande». Una chat per lezione, con il cestino per cancellarla. Il modello è quello della Revisione, oppure un altro scelto in Impostazioni › Modelli IA. Solo nello Studio, nascosta in zen e in lettura veloce.
- **Pin per categoria nelle Lezioni**: accanto a ogni gruppo (giorno, mese, materia o docente) puoi fissare una categoria in cima all'elenco; ogni raggruppamento ricorda la propria scelta. Il pin nell'intestazione sgancia la categoria fissata oppure fissa la ricerca in tutte le viste finché l'app resta aperta.
- **Modalità batch**: in Impostazioni › Modelli IA le fasi non interattive possono usare la variante batch di un modello OpenRouter (circa −50%, risposte entro 24 ore). Il job aspetta il provider senza occupare il worker e riprende da solo, anche con la finestra chiusa.
- **Chiusura con la X**: nell'app puoi scegliere se RT continua a lavorare in background (predefinito) o si chiude del tutto. Uscendo con lavori in corso RT chiede conferma e dice quanti sono.
- **Permessi**: «Controlla permessi» apre una pagina con tutti i permessi su Mac e Windows (microfono, cartelle, Keynote, elementi in background, rete locale, firewall) e il pulsante per aprire l'impostazione di sistema.
- **Presentazioni**: su Windows i `.pptx` si convertono anche con PowerPoint. Se non c'è un programma per convertirli (LibreOffice, Keynote o PowerPoint), RT lo dice prima dell'import e suggerisce di caricare il PDF.
- **Supporta RT**: in fondo alle Impostazioni c'è la pagina per sostenere RT con una donazione su Ko-fi (si apre nel browser). Ogni tanto compare anche un quadratino blu col cuore nella barra laterale: un clic porta alla pagina, tenendolo premuto si nasconde.
- **Più veloce**: descrizione e posizionamento delle immagini, ricerca immagini web, arricchimento e classificatori lavorano in parallelo.

### Correzioni

- **File .rt dal Finder**: aprire uno o più file .rt con doppio clic non blocca più RT (rotellina) e mostra la schermata di import.
- **Icona nei dialoghi Mac**: gli avvisi dell'app mostrano l'icona di RT al posto della cartella.
- **Ricerca senza risultati**: messaggio centrato con un'icona.

## 4.3.9b3 — 2026-11-23

Beta su PDF, elenco lezioni più rapido all'avvio e import dal Finder.

### Novità

- **QR nel margine alto**: nei PDF esportati il QR di RT è timbrato nel margine in alto a destra della prima pagina, fuori dal testo. L'intestazione mostra anche il docente.
- **Togliere logo e QR dai PDF**: in Impostazioni › Aspetto › PDF esportati un interruttore toglie del tutto logo, QR e «Rielaborato con RT». È acceso di default.
- **Elenco lezioni più rapido all'avvio**: i riepiloghi delle lezioni restano salvati tra un avvio e l'altro e si ricalcolano solo per le lezioni cambiate o dopo un aggiornamento di RT. Modificare i dati di una lezione non fa più ricalcolare tutte le altre.
- **Tempi nel log**: api.log registra durata e dimensione di ogni upload e il tempo di caricamento dell'elenco lezioni.

### Correzioni

- Nuova lezione: dal Finder si possono scegliere di nuovo anche PDF, zip e documenti, non solo l'audio.
- Guida e README: fornitori AI effettivamente supportati, privacy con la propria chiave, promemoria sul consenso del docente, firma del codice per Windows.

## 4.3.9b2 — 2026-11-18

Beta che allinea la 4.3.9 alla 4.3.8.2: chi è sulla 4.3.9b1 riceve anche il QR del sito nei PDF.

### Novità

- **QR del sito nei PDF** (dalla 4.3.8.2): nella prima pagina dei PDF esportati, accanto al titolo, un piccolo QR con il logo di RT porta al sito (atturk.github.io/rt).

## 4.3.9b1 — 2026-11-17

Beta su immagini dei materiali, didascalie e formule.

### Novità

- **Didascalie chiare**: le immagini prese dai materiali mostrano il titolo della slide seguito da file e pagina («Titolo — file, pagina N»). Nel visore il titolo è in evidenza e il riferimento è in grigio; nel PDF stampato la didascalia va su due righe. Le lezioni già fatte si aggiornano alla prossima costruzione.
- **Collocazione delle slide più pulita**: le slide di un'altra lezione (fuori tema) non finiscono più nella lezione come «non collocate»; indici e copertine restano fuori; due foto della stessa slide finiscono nello stesso posto. Ogni pagina lascia una riga 📎 in api.log con candidate, punteggi ed esito.
- **Nuova lezione**: la barra delle impostazioni di una fonte va a capo invece di uscire dal riquadro.

### Correzioni

- Le pagine dei materiali non collocate compaiono nel gruppo immagini della loro sezione, non più sciolte in fondo.
- Le formule LaTeX con le barre raddoppiate dal modello (per esempio «mathrmCaO») si leggono di nuovo bene. Le lezioni già salvate vanno rigenerate.
- Il testo delle figure passato al classificatore è scritto come frasi, non come lista grezza.
- Nel log, una foto già letta dice «già letta in precedenza» invece di «Vision 0 chiamate».

## 4.3.8.2 — 2026-11-17

Il sito di RT e il QR nei PDF.

### Novità

- **QR del sito nei PDF**: nella prima pagina dei PDF esportati, accanto al titolo, c'è un piccolo QR con il logo di RT che porta al sito (atturk.github.io/rt), con la scritta «Rielaborato con RT». È nero su bianco, quindi si legge anche dalle stampe in bianco e nero.
- **Sito di RT** su GitHub Pages: pagina di presentazione, pagina Scarica che riconosce Mac o Windows e guida online.

## 4.3.8.1 — 2026-11-10

Correzione urgente per il Mac e la ruota degli stati.

### Correzioni

- **Permesso della cartella lezioni negato**: dopo un aggiornamento macOS chiede di nuovo a RT il permesso per la cartella delle lezioni (es. Scrivania). Se lo neghi, RT non mostra più «Operation not permitted» a ogni avvio: spiega cosa fare, offre di aprire Impostazioni → Privacy e sicurezza → File e cartelle e si chiude senza toccare nulla.
- I servizi in background (bot e worker) ripartono sempre dopo un aggiornamento, anche se un passo della preparazione non riesce.
- **Ruota degli stati** nella lista lezioni: gli stati personalizzati compaiono col loro colore (prima finivano nel giallo di «in apprendimento»), e il suggerimento li elenca.

## 4.3.8 — 2026-11-09

Raccoglie le beta da 4.3.8b1 a 4.3.8b8: guida dentro l'app, Studio più rapido, esportazione unificata, arricchimento più fedele e tante correzioni.

### Novità

- **Guida di RT** dentro l'app anche senza rete, con ricerca e immagini: «?» nell'intestazione, F1 o ⌘?, menu Aiuto (su Mac la ricerca del menu trova anche le voci). Una pagina spiega la privacy.
- **Primo avvio** con una lezione di esempio gratuita e la stima del costo per lezione; **backup leggero** (database e testi) prima di ogni aggiornamento, tenendo gli ultimi 5.
- **Studio**: prima selezioni il testo e poi premi E, G, V o C; stati delle unità personalizzati (nome, colore, icona, ordine, «Salta in Studio»); player audio a scomparsa (P) che segue l'unità; domande dell'unità col tasto D; valutazione delle risposte con correttezza, completezza e attinenza e una domanda di approfondimento quando serve.
- **Copiare in Studio**: Cmd+A seleziona solo l'unità, Cmd+C la copia formattata, Cmd+Option+C in Markdown, **Cmd+K le keywords dell'unità** (una per riga, con un avviso in basso). Le scorciatoie si cambiano in Impostazioni → Editor e scorciatoie. Nella pagina lezione c'è anche il pulsante «Copia le keywords».
- **Lettura veloce**: mantiene i colori delle evidenziazioni, parte dalla parola selezionata e mostra lo stato dell'unità.
- **Esporta**: un solo menu per Markdown, PDF, Lezione (.rt) e fonti; quando il file è pronto scegli Salva, Condividi o Annulla. Con più lezioni selezionate, «Esporta PDF» ed «Esporta lezioni (.rt)» producono un file per lezione.
- **File di RT**: `.rt` per le lezioni, `.rtdb` per la collezione, `.rtcal` per l'orario, con la loro icona e il doppio clic che li apre in RT.
- **Affidabilità delle fonti** (alta, normale, bassa): la verifica si fida di più delle slide del docente e meno degli appunti.
- **Arricchimento**: visualizzazioni interattive nell'anteprima, infografiche con testo vero, controllo automatico di valori mancanti, idee più mirate, elementi generati visibili anche in Studio.
- **Immagini**: anteprima piccola che segue il cursore (con il divieto dove non si può rilasciare), più immagini insieme, togliere una sola occorrenza, slide dei pptx disegnate con LibreOffice o Keynote.
- **Accesso da altri dispositivi** (prima «Accesso da iPhone») con l'API di sola lettura per gli agenti.

### Correzioni

- Il rilascio delle immagini nel testo funziona al primo colpo; Condividi non mostra più «Autenticazione richiesta» senza token API salvato.
- Il player non si ferma più con le registrazioni Android; cambiare data o materia non invalida più la scaletta.
- «Mettimi alla prova · N» non conta le domande bloccate; LaTeX leggibile nella Verifica; tante piccole correzioni elencate nelle beta qui sotto.

## 4.3.8b8 — 2026-11-09

Beta con la copia rapida delle keywords dell'unità.

### Novità

- **Copia le keywords**: nella pagina lezione, accanto a «Mettimi alla prova su questa unità», un pulsante con l'icona di copia e una K copia negli appunti le keywords dell'unità, una per riga. Il pulsante compare solo se l'unità ha keywords.

## 4.3.8b7 — 2026-11-09

Beta di correzioni: trascinamento delle immagini nel testo, Condividi e stati di studio da saltare.

### Novità

- **Stati personalizzati da saltare**: in Impostazioni → Stati delle unità ogni stato personalizzato ha la casella «Salta in Studio». Aprendo lo Studio le unità con quello stato si saltano, come già succede con Appresa e Ignorata.

### Correzioni

- Le immagini trascinate dal pannello Arricchimento si rilasciano di nuovo nel testo al primo colpo, senza il segno di divieto sopra l'editor.
- Condividi (PDF, Markdown, fonti) non mostra più «Autenticazione richiesta» quando RT non ha il token API salvato, per esempio dopo un ripristino da un altro Mac.

## 4.3.8b6 — 2026-11-09

Beta con l'esportazione unificata, la copia rapida dell'unità in Studio e il trascinamento delle immagini più chiaro.

### Novità

- **Un solo Esporta**: nella lezione e nella selezione di più lezioni si sceglie solo cosa esportare; quando il file è pronto un riquadro chiede se salvarlo o condividerlo, oppure annullare (X o Esc), anche mentre RT lo prepara. Annullando non restano file temporanei.
- **Più lezioni insieme**: nella pagina Lezioni, con la selezione, ci sono «Esporta PDF» ed «Esporta lezioni (.rt)». Ogni lezione diventa un file a sé: Condividi li passa tutti al menu di sistema, Salva nell'app li mette in una cartella a scelta e nel browser in un solo zip.
- **Copiare un'unità in Studio**: Cmd+A (Ctrl+A) seleziona solo l'unità aperta, titolo compreso, senza barra né timestamp; Cmd+C la copia formattata secondo Impostazioni → Copia. Cmd+Option+C (Ctrl+Alt+C) copia l'unità in Markdown grezzo; la scorciatoia si cambia in Editor e scorciatoie.
- **Accesso da altri dispositivi**: la sezione delle Impostazioni prima chiamata «Accesso da iPhone» vale per qualsiasi telefono, tablet o computer della stessa rete Tailscale.

- **Arricchimento**: le visualizzazioni interattive si aprono interattive nell'anteprima, con un badge sulla miniatura; la «i» dei media generati mostra tipo, unità, descrizione e prompt; gli elementi generati compaiono anche in Studio dopo il testo dell'unità.
- **Infografiche fedeli**: le infografiche si disegnano con testo vero (niente più formule e numeri inventati dal modello di immagini), e prima di pubblicare una visualizzazione RT controlla che non mostri valori mancanti o testo fuori dai bordi, riprovando una volta.
- **Idee più mirate**: la domanda che decide se un'unità merita un elemento generato guarda cose concrete del testo (processi, confronti, strutture, formule, dati).

### Correzioni

- Trascinando le immagini l'anteprima resta in basso a destra del cursore anche sopra intestazione e barre laterali; dove non si può rilasciare compare un segno di divieto e il rilascio non fa nulla.

## 4.3.8b5 — 2026-11-07

Beta con il trascinamento delle immagini rifatto, le slide dei pptx, lo Studio più comodo con il player e diverse correzioni.

### Novità

- **Trascinare le immagini**: l'anteprima è piccola e sta in basso a sinistra del cursore, così vedi dove la lasci.
- **Togliere una sola immagine**: trascina la miniatura di un'unità sul pannello Media per togliere solo quella occorrenza; le altre restano. Si annulla con Cmd+Z.
- **Più immagini insieme**: nel pannello Media selezioni più immagini con Cmd/Ctrl+clic o Shift+clic e le trascini tutte in una volta.
- **Slide dei pptx**: RT disegna le slide con LibreOffice o Keynote, se installati, al posto delle icone di Quick Look.
- **Cambiare unità col player aperto**: Option+frecce (Alt+frecce su Windows) cambiano unità anche quando le frecce spostano l'audio. La scorciatoia si cambia in Impostazioni → Editor e scorciatoie.
- **Il player segue l'unità**: cambiando unità l'audio va all'inizio della nuova unità, senza cambiare play o pausa. Si spegne in Impostazioni → Aspetto e lettura.
- **Tasti P e L**: P apre e chiude il player in Studio e nella lettura veloce; i tooltip mostrano P e L.
- **Stati personalizzati**: nella barra dello Studio ogni stato ha il suo colore; in Impostazioni l'ordine si cambia trascinando le righe, e scrivere il nome non è più lento (si salva con Invio o uscendo dal campo).

### Correzioni

- Il player trascinato non salta più di lato all'inizio del trascinamento.
- Le registrazioni Android lunghe non si fermano più dopo pochi secondi in Studio.
- «Rileggi l'unità» nel ripasso apre l'unità nello Studio.
- Nel PDF della lezione tornano i pallini e i numeri degli elenchi.
- Le formule come `\mathrm{Ca^{2+}}` non perdono più `\m` nel testo rielaborato.
- Cambiare data o materia di una lezione non rende più obsolete scaletta e pre-elaborazione.
- La scheda generata dall'arricchimento non sparisce più nell'editor, e i media generati si possono trascinare nel testo.

## 4.3.8b4 — 2026-11-06

Beta con la condivisione da iPhone, il player audio spostabile e lo zoom che non rompe più la pagina.

### Novità

- **Condividi**: nel menu Esporta ci sono «Condividi PDF» e «Condividi lezione», che aprono il menu di condivisione del sistema (iPhone e Mac). Le voci si chiamano ora «Lezione (.rt)» e «Solo le fonti (zip)».
- **Stato del file**: mentre RT prepara un file da salvare o condividere compare una barra in basso con l'avanzamento, poi il bottone «Salva» o l'errore.
- **Domande dell'unità in Studio**: il blocco «Genera» in fondo all'unità non c'è più; il bottone con il cervello nella barra in alto (tasto D) apre le domande dell'unità che stai leggendo.
- **Player audio spostabile**: trascinalo dai bordi e si aggancia in basso, a sinistra o a destra; RT ricorda la posizione su ogni dispositivo. Sugli schermi stretti resta in basso.
- **Stesso docente**: nel salto tra lezioni (Studio e pagina della lezione) c'è una terza riga per la lezione prima o dopo dello stesso docente e della stessa materia.

### Correzioni

- Lo zoom dell'app (Cmd + e Cmd −, Impostazioni → Aspetto) usa lo zoom vero della finestra e non rompe più il disegno della pagina della lezione. Nel browser vale lo zoom del browser.
- I download dalla web app su iPhone ora funzionano anche per Markdown, zip e fonti.
- In Studio il player audio ricorda se era aperto o chiuso; tolto il bottone ▶ dell'unità.
- Le barre laterali di Impostazioni e Guida scorrono quando lo zoom è alto.
- Immagini e classificatore non si fermano più con «ValidationError … cost_details»: il servizio di classificazione ora manda dettagli di costo in più, che RT ignora.

## 4.3.8b3 — 2026-11-05

Beta con le correzioni sulla beta 2, il ripasso «da professore» e gli stati di studio personalizzati.

### Novità

- **Menu Aiuto**: la guida si apre dal menu «Aiuto» nella barra dei menu, con tutte le pagine e le sezioni; su Mac il campo di ricerca del menu cerca anche nelle voci. Dentro l'app la guida si apre da Impostazioni → Guida o con F1.
- **Guida con immagini**: le pagine della guida possono contenere immagini, e l'ordine delle pagine si decide in un solo file.
- **Valutazione delle risposte**: per le domande mirate e vaste RT mostra correttezza, completezza e attinenza (quanto la risposta segue quello che dice l'unità). La valutazione considera la correttezza generale della risposta, non solo l'unità.
- **Domanda di approfondimento**: se la risposta va nella direzione giusta ma è incompleta o poco attinente, RT fa una domanda in più per aiutarti a completarla e poi valuta tutto insieme. Si può saltare.
- **Stati di studio personalizzati**: in Impostazioni puoi creare nuovi stati per le unità (nome, colore, icona) e decidere l'ordine in cui il tasto S li fa scorrere, insieme a quelli predefiniti.
- **Audio in Studio**: un player a scomparsa (icona cuffie) con velocità e salti di 5 secondi; quando è aperto le frecce spostano l'audio invece di cambiare unità.

### Correzioni

- Il bottone «Indietro» della guida ora esce sempre dalla guida.
- Tolti il «?» nelle pagine e il bottone «Genera domande» del ripasso vuoto, che portava alla lezione invece di generare.

## 4.3.8b2 — 2026-11-04

Beta con la guida, il primo avvio e la sicurezza degli aggiornamenti.

### Novità

- **Guida di RT**: dentro l'app anche senza rete, con ricerca. Si apre con «?» nell'intestazione, con F1 o ⌘?, dal menu «Guida di RT» e dai piccoli «?» nelle finestre più complesse. La stessa guida sarà pubblica sul sito di RT.
- **Primo avvio**: con la libreria vuota, RT propone una lezione di esempio già pronta (non costa niente) e mostra una stima del costo per lezione con i modelli scelti, anche in Impostazioni → Modelli.
- **Backup prima degli aggiornamenti**: prima di installare una nuova versione RT salva database e testi delle lezioni (senza audio e immagini) e tiene gli ultimi 5. Se il backup non riesce, l'aggiornamento non parte. Si ripristinano dal menu «Ripristina dati prima di un aggiornamento…».
- **Privacy**: una pagina della guida spiega cosa resta sul computer e cosa esce, e verso chi.

### Correzioni

- Dopo «Genera le domande» su un'unità con segnalazioni aperte RT spiega che le domande compariranno quando avrai deciso le segnalazioni, con il link alla Verifica.

## 4.3.8b1 — 2026-11-04

Beta con le novità dello Studio, l'affidabilità delle fonti, i file di RT e l'accesso per gli agenti.

### Novità

- **Studio, prima la selezione**: seleziona il testo e poi premi E, G, V o C (o il pulsante): lo strumento si applica una volta sola alla selezione. Senza selezione funziona come prima.
- **Lettura veloce**: mantiene i colori delle evidenziazioni, parte dalla parola selezionata e mostra lo stato dell'unità accanto al titolo (clic o S per cambiarlo), anche in zen. Avviso quando il filtro Irlen copre i colori, con «Non mostrare più».
- **Affidabilità delle fonti** (alta, normale, bassa) in Dettagli → Fonti e in Nuova lezione: la verifica si fida di più delle slide del docente e meno degli appunti. Con tutte le fonti normali non cambia niente.
- **File di RT**: le lezioni si esportano in `.rt`, la collezione in `.rtdb`, l'orario in `.rtcal`, con la loro icona. Un doppio clic li apre in RT; collezione e orario chiedono sempre conferma prima di sostituire qualcosa. I vecchi `.zip` funzionano ancora.
- **API di sola lettura per gli agenti** (Impostazioni → Accesso da iPhone): la chiave resta visibile con «Copia» e c'è un prompt pronto per Antigravity, Claude, pi o Codex. Le chiavi create prima vanno rigenerate una volta.

### Correzioni

- **Mettimi alla prova · N** non conta più le domande bloccate da segnalazioni aperte.
- Le formule nella Verifica si vedono anche nel testo intorno alla frase contestata.

## 4.3.7 — 2026-11-03

Raccoglie la beta 4.3.7b1: le correzioni dal test notturno del frontend 4.3.6, molte per l'iPhone.

### Correzioni

- **Verifica e Studio**: la riparazione del LaTeX non rompe più le citazioni delle segnalazioni salvate (regressione della 4.3.6, che poteva lasciare una lezione fuori dallo Studio). Una citazione rotta si ricalcola invece di far sparire tutte le decisioni.
- **Lezioni fantasma**: le cartelle temporanee di un'importazione non compaiono più tra le lezioni e nelle materie.
- **Domande in attesa della Verifica**: il ripasso salta anche le domande già fatte su unità con segnalazioni aperte; tornano quando le segnalazioni sono decise.
- **Dopo «Solo trascrizione»** c'è un solo pulsante «Continua» per scaletta e rielaborazione, senza «fonti nuove» né avvisi di Ricostruisci.
- **iPhone**: titolo intero e «Nuova lezione» nella pagina Lezioni, popup dello slot del calendario con tutti gli stati e la data leggibile, pannello Verifica leggibile, nomi delle fonti interi nei Dettagli.
- **Errori leggibili**: «Connessione al modello interrotta.», «Non riesco a leggere l'audio…» al posto del testo tecnico, che resta nei Dettagli.
- **«N lezioni mancanti»** dice di quale materia; l'aggiornamento dell'app mostra «Verifico il pacchetto…» invece di restare fermo al 99%.
- Niente scroll orizzontale nella lezione con la finestra stretta; avviso del duplicato con titolo e data leggibili, file vuoti rifiutati subito, sigle delle materie in maiuscolo, meno errori in console.

## 4.3.7b1 — 2026-11-03

Beta con le correzioni dal test notturno del frontend 4.3.6, molte per l'iPhone.

### Correzioni

- **Verifica e Studio**: la riparazione del LaTeX non rompe più le citazioni delle segnalazioni salvate (regressione della 4.3.6, che poteva lasciare una lezione fuori dallo Studio). Una citazione rotta si ricalcola invece di far sparire tutte le decisioni.
- **Lezioni fantasma**: le cartelle temporanee di un'importazione non compaiono più tra le lezioni e nelle materie.
- **Domande in attesa della Verifica**: il ripasso salta anche le domande già fatte su unità con segnalazioni aperte; tornano quando le segnalazioni sono decise.
- **Dopo «Solo trascrizione»** c'è un solo pulsante «Continua» per scaletta e rielaborazione, senza «fonti nuove» né avvisi di Ricostruisci.
- **iPhone**: titolo intero e «Nuova lezione» nella pagina Lezioni, popup dello slot del calendario con tutti gli stati e la data leggibile, pannello Verifica leggibile, nomi delle fonti interi nei Dettagli.
- **Errori leggibili**: «Connessione al modello interrotta.», «Non riesco a leggere l'audio…» al posto del testo tecnico, che resta nei Dettagli.
- **«N lezioni mancanti»** dice di quale materia; l'aggiornamento dell'app mostra «Verifico il pacchetto…» invece di restare fermo al 99%.
- Niente scroll orizzontale nella lezione con la finestra stretta; avviso del duplicato con titolo e data leggibili, file vuoti rifiutati subito, sigle delle materie in maiuscolo, meno errori in console.

## 4.3.6 — 2026-11-02

Raccoglie le beta 4.3.6b1 e 4.3.6b2 (dettagli sotto).

### Novità

- **La verifica controlla i materiali**: prima di segnalare un errore concettuale cerca nelle slide e nelle foto; se il dubbio è su quello che ha detto il docente, la segnalazione lo dice e mostra la prova.
- **Contesto della rielaborazione** (Impostazioni): «solo la macro-unità», in parallelo e più veloce (predefinito), oppure «tutte le unità precedenti».
- **Registrazione già caricata** e **materia nuova**: RT avvisa e chiede conferma prima di creare doppioni.
- **Materiali non collocati**: le pagine che non corrispondono a nessuna unità sono indicate tra le fonti.
- **Errori della web app in api.log**, con un messaggio in italiano e «Ricarica la pagina» se una pagina va in errore.

### Correzioni

- **Costi più bassi con i modelli OpenAI**: il prompt della lezione resta in cache tra un'unità e l'altra.
- **Export** che non blocca l'app, **PDF** anche dall'iPhone con Tailscale, riavvio dal messaggio se «Importa tutto» non riesce.
- **Importazione più robusta**: niente lezioni vuote dopo un errore, audio non leggibili rifiutati subito, lezioni fallite visibili nell'elenco.
- **Formule** LaTeX rovinate dagli escape riparate; domande, classificatore ed etichette in parallelo.
- **Aggiornamento dell'app**: la pagina non si ricarica più prima del riavvio; api.log senza le richieste ripetute ogni pochi secondi.

## 4.3.6b2 — 2026-11-02

Beta con le correzioni dal controllo qualità del 2 novembre.

### Novità

- **La verifica controlla i materiali**: prima di segnalare un errore concettuale, la verifica cerca nelle slide e nelle foto della lezione. Se il docente ha usato quella definizione, la segnalazione sparisce. Se il dubbio è su quello che ha detto il docente, la segnalazione lo dice e mostra la prova.
- **Contesto della rielaborazione** (Impostazioni): «solo la macro-unità», con le macro-unità rielaborate in parallelo (predefinito, più veloce), oppure «tutte le unità precedenti», una dopo l'altra.
- **Registrazione già caricata**: se l'audio è già in un'altra lezione, RT te lo dice e ti chiede se vuoi crearla lo stesso.
- **Materia nuova**: RT chiede conferma prima di crearne una, per evitare doppioni scritti in modo diverso.
- **Materiali non collocati**: le pagine dei materiali che non corrispondono a nessuna unità sono indicate tra le fonti.

### Correzioni

- **Costi più bassi con i modelli OpenAI**: il prompt della lezione resta in cache tra un'unità e l'altra.
- **Formule**: i comandi LaTeX rovinati dagli escape (come `\frac` o `\theta`) vengono riparati, senza toccare le formule su più righe.
- Le domande e lo Studio saltano le unità con segnalazioni ancora aperte e lo dicono.
- La verifica della deriva tiene conto anche dei materiali del docente.
- Un file audio non leggibile viene rifiutato subito con un messaggio chiaro, e le lezioni fallite restano visibili nell'elenco.
- Domande, classificatore ed etichette delle sezioni lavorano in parallelo: sono più veloci.
- Correzioni minori nei testi e nei messaggi.

## 4.3.6b1 — 2026-11-02

Beta con i risultati della revisione del codice e della revisione dell'entrata dei dati.

### Correzioni

- **Errori della web app in api.log**: gli errori del frontend finiscono nel registro, e se una pagina va in errore compare un messaggio in italiano con «Ricarica la pagina».
- **Export**: preparare una lezione da esportare non blocca più il resto dell'app.
- **PDF**: funziona anche quando usi RT dall'iPhone con Tailscale.
- Se «Importa tutto» non riesce, puoi riavviare RT dal messaggio di errore.
- api.log non registra più le richieste ripetute ogni pochi secondi.
- **Importazione più robusta**: se l'aggiunta delle fonti fallisce non resta una lezione vuota; l'ora del calendario si collega anche quando un import audio si ferma dopo la creazione della lezione; via API si accettano audio e appunti senza materiali; l'ispezione dei PDF nel popup di import ha il limite di dimensione e non va più in errore con un nome file vuoto.
- **Aggiornamento dell'app**: la pagina non si ricarica più prima che RT si sia riavviato dopo «Installa e riavvia».
- «1 lezione mancante» al singolare.
- **Novità**: il testo in grassetto appare senza asterischi.
- Sparito l'avviso «fitz API deprecated» di PyMuPDF.

## 4.3.5 — 2026-11-01

Raccoglie le correzioni arrivate dopo la 4.3.4.2.

### Novità

- **Nuova lezione senza argomenti**: gli argomenti li scrive l'IA con la scaletta. Il nome della lezione è data, materia e, se c'è, l'ora. Le lezioni che hai già tengono il loro nome.
- **Import ZIP**: se una lezione con stessa data, materia e ora c'è già, RT chiede se rimpiazzarla, tenerle entrambe o saltarla, e propone di scaricarne prima una copia. Se il rimpiazzo non va a buon fine, la lezione originale torna com'era.
- **Menu dell'app › Autenticazione**: «Copia token» e «Rigenera token…».

### Correzioni

- **Verifica con i modelli OpenAI** (anche tramite OpenRouter): non fallisce più per lo schema della risposta.
- **Prova del modello visivo**: niente più «non ha riconosciuto il colore» con i modelli che ragionano. Il messaggio dice perché la prova non è riuscita e api.log riporta la risposta.
- **Aggiornamento dell'app**: se la connessione cade durante il download, il messaggio lo dice chiaramente e propone di riprovare.
- Valori troppo lunghi nei segreti, nelle variabili e nelle istruzioni del classificatore vengono rifiutati prima di salvarli, invece di rompere le impostazioni.
- Richieste con id o materie non validi rispondono con un errore chiaro invece che con un errore interno.

## 4.3.4.2 — 2026-10-30

### Correzioni

- **Lezione aggiornata con una fonte nuova**: Preparazione, Scaletta e Rielaborazione non risultano più da rifare e lo Studio non si blocca più.
- **Versioni**: al primo aggiornamento di una lezione costruita prima delle Versioni si salva anche la lezione com'era.
- La barra «Lezione aggiornata» chiusa con la × non torna quando rientri nella lezione.
- **Nuova lezione**: un file scelto due volte si carica una volta sola, con un avviso; i formati audio non supportati vengono fermati prima del caricamento.
- Un intervallo di pagine sbagliato dice quale file è, invece di «Materiale non leggibile».
- L'ora del calendario degli appunti si registra anche quando la lavorazione non riesce.
- **Preparazione più veloce**: foto e materiali si leggono in parallelo.
- Se il classificatore non riesce, nel registro c'è il motivo.

## 4.3.4.1 — 2026-10-28

### Correzioni

- **Registri con data e ora**: ogni riga di api.log e worker.log comincia con data e ora (con i millesimi), anche le richieste, i messaggi dei job e gli errori. Serve a misurare quanto durano le operazioni.

## 4.3.4 — 2026-10-28

Raccoglie la beta 4.3.4b1 e le correzioni successive (dettagli della beta sotto).

### Novità

- **Il modello decisionale guarda le immagini**: Jev 1.14 riceve l'immagine e decide se è contenuto, introduttiva o irrilevante e in quale unità va, senza descriverla prima. Si sceglie in Impostazioni > Modelli > Modelli decisionali (Lettura immagini).
- **Pagine delle fonti come immagine**: nella stessa riga, «Lettura pagine delle fonti» fa collocare le pagine con figure guardando la pagina invece della sua descrizione. Il default resta la descrizione.
- **Fonti in tre modalità** (Testo, Testo e immagini, Solo immagini) con uso e pagine scelti per ogni materiale nella Nuova lezione; i default stanno in Impostazioni > Lavorazione > Fonti.
- **Informazioni** sulle immagini nel pannello e nell'archivio; la ricerca trova anche descrizioni e testo delle pagine.
- **Testo dello Studio**: in Impostazioni > Aspetto si scelgono il font (Sistema, Seravek, Avenir Next, Georgia, OpenDyslexic) e la dimensione, la stessa di + e − nello Studio.
- Tolta la sezione «Studio» dalle impostazioni.

### Correzioni

- Nel PDF il timecode compare solo accanto al titolo dell'unità, non anche sotto.
- Se l'aggiornamento dall'app non riesce, il popup dice il motivo.
- Formule a blocco distanziate dal testo e comandi LaTeX rovinati dagli escape JSON riparati.

## 4.3.4b1 — 2026-10-26

### Novità

- **Il modello decisionale guarda le immagini**: Jev 1.14 riceve l'immagine stessa e decide se è contenuto, introduttiva o irrilevante e in quale unità va, senza descriverla prima. Si sceglie in Impostazioni > Modelli > Modelli decisionali (Lettura immagini); se un'immagine viene rifiutata si ripiega sul descrittore.
- **Informazioni** sulle immagini, nel pannello e nell'archivio: testo estratto, descrizione e ruolo. La ricerca nell'archivio trova anche le descrizioni e il testo delle pagine.
- **Fonti in tre modalità**: Testo, Testo e immagini (testo più descrizioni, le pagine diventano media), Solo immagini (il modello colloca ogni pagina, senza testo). I PDF orizzontali partono da Testo e immagini, quelli verticali da Testo; Word, TXT e Markdown solo Testo. I default si cambiano in Impostazioni > Lavorazione > Fonti.
- **Nuova lezione**: un clic su un materiale apre sotto il riquadro modalità, uso e pagine, con il cestino. Senza registrazione c'è sempre una guida (la prima fonte con testo, o quella scelta); con la registrazione la guida è l'audio. Tolte la graffetta e la stellina.
- Vision descrive solo le pagine scelte, e un PDF aperto nel pannello finisce nell'archivio: usato poi come fonte non si rilegge.

### Correzioni

- Formule a blocco distanziate dal testo; i comandi LaTeX come `\frac`, `\beta` e `\theta` rovinati dagli escape JSON si riparano, anche nei documenti già scritti.

## 4.3.3.1 — 2026-10-25

### Correzioni

- **Installa e riavvia**: l'installazione prosegue in background con una barra di avanzamento, invece di lasciare il pulsante grigio per minuti. Il .dmg si monta senza la seconda verifica (lo SHA256 è già controllato), RT si riapre solo a finestra vecchia chiusa e i passaggi finiscono in `updates/install.log`.
- **GitHub non risponde (403/429)**: quando il limite dell'API è esaurito, il controllo degli aggiornamenti usa il feed delle release e SHA256SUMS, che non hanno quel limite.
- **Esportazione** molto più veloce: audio, immagini e PDF non vengono ricompressi e ogni file si legge una volta sola. Sul Mac il worker non gira più come processo «Background», che macOS rallentava.
- La graffetta delle sezioni principali sta sotto il titolo, non di fianco.

## 4.3.3 — 2026-10-25

Raccoglie le beta 4.3.3b1–b4 (dettagli sotto).

### Novità

- **Immagini delle unità**: una graffetta con il numero accanto al timer apre le immagini sotto il titolo, anche nelle sezioni principali. Nel testo un clic apre il visore, il doppio clic mostra il markdown, tenendo premuto la sposti. Nello Studio graffetta e timecode stanno sotto il titolo; **M** apre le immagini.
- **Esporta e importa** tutto su un altro PC, senza far uscire le chiavi API.
- **Lezioni mancanti**: con l'«Inizio del periodo» impostato, un piccolo avviso accanto a ogni gruppo (materia, giorno, mese, docente). Al passaggio del mouse dice quante sono, con un clic le elenca in ordine di calendario e porta al blocco.
- **Lezioni**: l'anello di studio è sul bordo destro e sotto il titolo compaiono «Verificato» e il numero di media. Tornando da una lezione, la sua riga è al centro ed evidenziata.
- **Studio**: stato che cambia subito con S, strumenti in un gruppo unico, lettura veloce con conto alla rovescia e zen sospeso durante la lettura.
- **Pannello arricchimento** allargabile dal bordo sinistro a qualsiasi altezza dello scorrimento.
- Job sempre 8 in parallelo, con la trascrizione locale una alla volta. Esercizi che danno i dati e non il metodo. Gruppi che si aprono al passaggio del mouse e restano aperti 3 s.

### Correzioni

- Sul Mac il worker ignorava il numero di job in parallelo.
- Le immagini delle sezioni principali non stanno più tutte aperte nel testo: vanno nella loro graffetta.
- Trascinando un'immagine si vede solo l'immagine, non il testo sotto; niente più sfarfallio né immagini doppie dopo la classificazione.
- Formule nelle domande in LaTeX, aggiornamenti dall'app senza loop verso GitHub, lezione già esistente segnalata con i suoi dati.
- Il riepilogo della settimana nel calendario non elenca più le ore da recuperare: le mostra l'avviso delle lezioni mancanti.

## 4.3.3b4 — 2026-10-23

### Novità

- **Job in parallelo**: sempre 8, l'impostazione non c'è più. La trascrizione locale resta una alla volta.
- **Esercizi**: la traccia dà solo i dati, non il metodo. Il template generale si aggiorna da solo se non l'hai modificato.
- **Immagini nel testo**: un clic apre il visore, o la porta al centro del pannello se è aperto; doppio clic mostra il markdown; tenendo premuto la sposti. Nel pannello l'immagine scelta si evidenzia con un piccolo rimbalzo.
- **Studio**: graffetta e timecode piccoli sotto il titolo dell'unità, nascosti in zen. **M** apre e chiude le immagini.
- **Calendario**: nel riepilogo della settimana ogni ora da recuperare porta al suo blocco.
- **Stato di studio** istantaneo: con S o il pulsante si cicla fra gli stati senza attese; si salva l'ultimo appena ti fermi.
- **Lezioni**: l'anello di studio sta sul bordo destro; sotto il titolo compaiono «Verificato» e il numero di media, se ci sono. Tornando da una lezione, la sua riga è al centro ed evidenziata per 2 s.
- **Lezioni mancanti**: l'avviso compare in ogni raggruppamento (materia, giorno, mese, docente) e l'elenco si apre al passaggio del mouse. Serve l'«Inizio del periodo» nel riepilogo della settimana.
- **Strumenti dello Studio** (evidenziatore, gomma, Verifica, Chiedi, cestino) in un solo gruppo che si apre al passaggio del mouse; chiuso mostra lo strumento attivo.
- **Gruppi che si aprono al passaggio del mouse** (Aggiorna, matita del calendario, strumenti dello Studio, lezioni mancanti) restano aperti 3 s dopo l'uscita; un clic altrove o Esc li chiude subito.

### Correzioni

- Sul Mac il worker ignorava il numero di job in parallelo.
- Niente più sfarfallio trascinando un'immagine nel testo; si può lasciare anche sulla graffetta vuota.
- Dopo la classificazione l'immagine non compare più anche grande sotto la sezione.
- Passando da zen alla lettura veloce lo zen si sospende e torna all'uscita.

## 4.3.3b3 — 2026-10-22

### Novità

- **Lezioni mancanti**: dalle info di una settimana la imposti come inizio del periodo accademico. Se una materia ha meno lezioni elaborate di quelle svolte (contando cambi d'orario, annullate e da saltare), accanto al nome compare un piccolo avviso; il popup elenca le lezioni mancanti e la data porta al blocco nel calendario. Si nasconde dalle impostazioni.
- **Esporta e importa**: dal menu dell'app esporti tutto in un file e lo importi su un altro PC. Le chiavi API non escono mai dal computer: all'importazione restano quelle locali.
- **Lezione già esistente**: se i metadati sono già usati da un'altra lezione, RT dice quale e permette di cambiarli.
- **Anello e scudo**: quando ogni unità ha uno stato diverso da «da apprendere» l'anello mostra una spunta; lo scudo compare solo sulle lezioni verificate.
- **Lettura veloce**: conto alla rovescia prima di partire (0–10 s, predefinito 3), saltato se riprendi entro 5 s dalla pausa. Il rumore di fondo entra ed esce in 1 s. Le formule lunghe si adattano allo spazio reale e restano centrate.
- **⌘/Ctrl + Invio** invia la risposta scritta; Invio va a capo.

### Correzioni

- Le formule nelle domande generate sono scritte in LaTeX e quindi rese correttamente.
- Niente più bordo nero attorno ai campi di testo attivi.

## 4.3.3b2 — 2026-10-22

### Correzioni

- **Aggiornamenti dall'app**: il popup non interroga più GitHub in loop (HTTP 429, download non riuscito). Come nella 4.3.2.2.

## 4.3.2.2 — 2026-10-22

### Correzioni

- **Aggiornamenti dall'app**: il popup controllava gli aggiornamenti senza fermarsi, finché GitHub smetteva di rispondere (HTTP 429) e il download falliva. Ora controlla una volta sola, «Controlla ora» va su GitHub al massimo una volta al minuto e, se GitHub non risponde, resta valido l'ultimo controllo riuscito.

## 4.3.3b1 — 2026-10-21

### Novità

- **Immagini della sottounità**: una graffetta con il numero accanto al timer apre le immagini in riga sotto il titolo. Trascinando un'immagine sulla graffetta finisce nella sezione, nel testo resta dove la lasci e si ridimensiona. Le miniature si spostano tra sezioni e testo. L'impostazione «Dove le lascio» non c'è più.
- **Pannello arricchimento**: si allarga trascinando il bordo sinistro. Cliccando un'immagine nella lezione, il pannello la porta al centro.
- **Archivio** più veloce ad aprirsi, con un'anteprima animata mentre carica. Le pagine dei PDF non compaiono più come immagini singole.
- **Selezione multipla**: dai dettagli puoi rielaborare o rigenerare tutte le lezioni scelte insieme.
- **Genera domande**: il popup si chiude e la generazione continua in background.
- Verifiche: le formule nelle issue sono rese come nel testo.

Contiene anche la correzione della 4.3.2.1.

## 4.3.2.1 — 2026-10-21

### Correzioni

- **Nuova lezione con più audio da unire**: l'import non si ferma più con «Impossibile unire i file audio». Se qualcosa va storto non resta una lezione a metà, e il nuovo tentativo non risponde più «Esiste già una lezione con questi metadati».

## 4.3.2 — 2026-10-21

Raccoglie le beta 4.3.2b1, b2 e b3 (dettagli sotto).

### Novità

- **Archivio delle fonti**: PDF, audio e immagini già usati non si rielaborano più. Nuova pagina **Archivio** per ignorare, ritagliare o riusare le pagine in altre lezioni; **Aggiungi fonte** accetta anche Word e testo e sceglie cosa estrarre e come usarlo (Guida, Contesto, Integra).
- **Esporta PDF**: la lezione in A4, con le immagini sotto il titolo due per riga e quelle nel testo dove le hai messe.
- Calendario: vista annuale, **Vai alla settimana**, copia e incolla di settimane, esportazione e importazione dell'orario (`.rtcal`), docenti per materia.
- Lezioni: vista fissabile con la puntina, elenco senza raggruppamenti e ordine **(Ri)create di recente**.
- Studio e lettura: lettura veloce con scorciatoie, zoom dell'interfaccia e del testo, evidenziatore che si spegne dopo l'ultimo colore.
- Domande: ogni risposta resta nello storico, con la pagina **Risposte**.
- App: aggiornamenti in un popup con **Installa e riavvia**, notifiche a fine lavoro, apertura di audio e PDF dal Finder, registrazione vocale con permesso del microfono, firma ad-hoc e istruzioni nel DMG.
- Copia con formattazione scelta in Impostazioni › Copia, job tutti con un nome leggibile, backup con avanzamento.

### Correzioni

- Verifiche: le issue di un'unità sparita dopo una rielaborazione si chiudono da sole.
- Audio che si interrompeva al primo ascolto, formule nelle domande, risposte vocali senza parlato, import di archivi in anteprima e varie correzioni su Windows.
- Il browser che prepara il PDF lavora nascosto: niente più "Chrome for Testing" nel Dock.

## 4.3.2b3 — 2026-10-21

### Novità

- **Esporta PDF**: la lezione in A4, leggibile anche ingrandendo. Le immagini sotto il titolo vanno due per riga a mezza pagina; quelle nel testo restano dove le hai messe, con la larghezza che hai scelto.
- Lezioni: si possono spegnere tutti i raggruppamenti per avere un elenco unico, e c'è l'ordine **(Ri)create di recente**, per l'ultima volta in cui la lezione è passata da scaletta, rielaborazione o documento.
- I job hanno tutti un nome leggibile (prima alcuni comparivano come `enrichment_generate` o `review_unit`). Il popolamento iniziale dell'archivio si chiama "Archivio delle fonti" e mostra l'avanzamento lezione per lezione.
- Studio: dopo l'ultimo colore l'evidenziatore si spegne, e la volta dopo riparte dal giallo.

### Correzioni

- Verifiche: dopo una nuova rielaborazione le issue di un'unità che non c'è più si chiudono da sole, invece di restare "Da riconfermare" e rimbalzare l'una sull'altra.

## 4.3.2b2 — 2026-10-20

### Novità

- **Archivio delle fonti**: un PDF, un audio o un'immagine già usati in una lezione non si rielaborano più quando tornano in un'altra (niente nuove trascrizioni né descrizioni).
- Nuova pagina **Archivio**, dal pannello Arricchimento: tutti i file mai aggiunti, con le pagine usate da ogni lezione. Le pagine si possono ignorare (l'AI non le legge più), ritagliare o eliminare, e un file o alcune sue pagine si aggiungono a un'altra lezione senza rielaborarli.
- **Aggiungi fonte** riconosce i file già nell'archivio e propone le pagine da dove ci si era fermati; per ogni fonte si sceglie cosa estrarre (solo testo o anche immagini) e come usarla (Guida, Contesto, Integra). Si possono aggiungere documenti Word (.docx) e file di testo (.txt).
- Uso **Integra**: una fonte da integrare entra davvero nella lezione. La scaletta la vede e può aggiungere unità per gli argomenti che la registrazione non tratta.
- Pannello Arricchimento: pulsante Archivio in cima, filtro **Da descrivere** e una barra della selezione nuova con Descrivi, Posiziona, Inserisci, Ritaglia, Togli dal testo ed Elimina dalla lezione.
- Un'immagine trascinata nel testo va sotto il titolo della sottounità su cui la lasci, evidenziata mentre trascini. In Impostazioni › Editor si può scegliere "Dove le lascio", e allora le immagini si ridimensionano dagli angoli. Con il pannello Arricchimento aperto, un clic su un'immagine del testo la seleziona fra i media.
- Le domande riposte si possono rispondere davvero: la vecchia risposta e la correzione non compaiono più subito. Ogni risposta resta nello storico, e la pagina **Risposte** (dal pannello Domande) le mostra tutte per la lezione.
- Copia: il testo copiato da RT (per esempio in Anki) tiene grassetto, corsivo ed evidenziazioni ma non il colore del testo; le formule arrivano come `\( \)` e `\[ \]`. In Impostazioni › Aspetto e lettura › **Copia** si sceglie cosa tenere.
- Nell'app gli aggiornamenti arrivano in un popup: si scaricano mentre usi RT e si installano quando vuoi con **Installa e riavvia**. Il file scaricato resta anche se chiudi RT. Chi è sul canale beta riceve anche le beta dall'app.
- Nell'app arriva una notifica quando un lavoro lungo finisce o aspetta una tua decisione, e l'icona nel Dock mostra quanti lavori sono in corso.
- Puoi aprire audio e PDF con RT dal Finder ("Apri con") o trascinandoli sull'icona nel Dock: si apre Nuova lezione con quei file.
- Il DMG spiega nello sfondo come installare RT e come aprirlo la prima volta con "Apri comunque". RT.app ha una firma ad-hoc: macOS non la dà più per danneggiata.

### Correzioni

- Un archivio completo di una lezione ancora in anteprima ("(anteprima).zip") si importa di nuovo: prima era rifiutato con "File non dichiarati nel manifesto".
- Studio: entrando in lettura nessuno strumento è selezionato; con Chiedi o Verifica aperti le scorciatoie degli strumenti funzionano di nuovo.
- Windows: aggiungere un materiale scegliendo le pagine e ritagliare una pagina dell'archivio non falliscono più; l'archivio non conta due volte la stessa lezione.
- Calendario annuale: la settimana selezionata si vede anche quando ha la barretta del cambio d'orario.

## 4.3.2b1 — 2026-10-19

### Novità

- Calendario: vista annuale, **Vai alla settimana** con la griglia delle settimane (mesi separati, settimane passate e future distinte, senza leggenda), copia e incolla di una settimana stampo dentro Modifica, anche su più settimane dalla vista annuale.
- Impostazioni › Materie: esporta l'orario del calendario e importalo da un file `.rtcal`, tutto o solo in un periodo, con avviso se sostituisce un orario esistente.
- Docenti per materia: si salvano da soli, si suggeriscono nel campo Docente e si gestiscono in Impostazioni › Materie. Nel popup del calendario Invio conferma.
- Lezioni: la puntina accanto a Cerca fissa la vista (raggruppamento, ordine, ricerca e filtri) e la ritrova al rientro; una modifica la sblocca.
- Lettura veloce: L entra ed esce dalla lettura veloce, S cambia lo stato di studio, Option/Alt+frecce e due pulsanti piccoli passano all'unità precedente o successiva; durante la lettura i controlli si attenuano.
- Zoom dell'interfaccia (Aspetto, menu dell'app e Cmd/Ctrl +/−) e zoom del solo testo nello Studio con + e −.
- Media della lezione: vista con una pagina per riga, anteprima grande tenendo premuto su una miniatura, file scelti visibili in **Aggiungi PDF o foto**, anche un'immagine sola nel testo si mostra in miniatura.
- Media: nuovo pulsante **Elimina** nella selezione. **Togli dal testo** funziona anche sugli elementi dell'arricchimento, che restano nei media.
- **Informazioni su RT** con logo, versione e build reali, anche in Impostazioni › Info.
- Backup con avanzamento e **Salva una copia…** in un file zip.
- Preparazione più veloce: pagine dei materiali lette in parallelo e insieme alla trascrizione, avanzamento più chiaro e tempi registrati.
- Nell'app la registrazione vocale funziona: RT chiede il permesso del microfono al primo uso. Il menu ha **Controlla permessi**, che lo richiede o apre l'impostazione di sistema se era stato negato.
- I pulsanti a icona disattivati mostrano comunque il suggerimento, con il motivo dove serve.

### Correzioni

- L'audio della lezione non si interrompe più dopo pochi secondi al primo ascolto: la copia riproducibile si prepara una volta sola e quelle rovinate dalle versioni precedenti vengono rifatte.
- Le formule nelle domande (testo, alternative e commento della valutazione) si vedono rese.
- Una risposta vocale senza parlato non viene più valutata: RT dice che non ha rilevato parlato e si può rispondere di nuovo. Una lezione con trascrizione vuota lo dice chiaramente.
- Nell'editor non compaiono più i commenti tecnici dei blocchi dell'arricchimento.
- Nelle visualizzazioni le frecce dei vettori non diventano più quadratini (vale per quelle generate da ora).
- La scheda **Scaletta da approvare** resta visibile durante l'aggiornamento della lezione.
- «Da capo» senza arricchimento, icone delle unità che non sfarfallano, collegamento all'ora del calendario conservato durante un import.

## 4.3.1.1 — 2026-10-19

### Correzioni

- **Rifare tutte le fasi** non si blocca più in un ciclo sulla scaletta: approvata la scaletta, la lezione passa alla rielaborazione invece di rigenerarla e chiederne di nuovo l'approvazione all'infinito.

## 4.3.1 — 2026-10-19

### Novità

- L'app apre RT nella sua finestra, già autenticata, invece che nel browser. Chiudere la finestra lascia RT acceso in background; **Esci da RT** nel menu lo spegne. Il menu raccoglie aggiornamenti, cartella dati, registri, backup, diagnostica e **Apri nel browser**.
- Su Windows sparisce la finestra nera del terminale: il server di RT gira nascosto.
- Sul Mac con Apple Silicon, `rt -u` propone di passare all'app con un sì (anche con `rt app install`): lezioni, configurazione e chiavi restano in `~/.rt`, e i comandi `rt` della vecchia cartella passano all'app.
- Studio: copiando un testo con formule si copia il LaTeX, come nella pagina della lezione. Durante la selezione le formule si mostrano in LaTeX, l'evidenziatore non le rompe più e Verifica e Chiedi ricevono la citazione esatta.
- Fasi della lezione a sole icone: esegui la pipeline, riesegui tutti i passaggi oppure ricomincia da capo rileggendo anche le fonti (trascrizione e documenti). La validazione di scaletta e bozza è uno scudo sulla riga della fase.
- Accanto all'orario di ogni unità due piccole icone portano allo Studio di quell'unità o alle sue domande; se non ci sono domande si apre la generazione. Sul computer compaiono passandoci sopra, sul telefono si vedono sempre.
- Calendario: la settimana tipo si modifica anche per un intervallo di settimane, scelto da una griglia annuale che mostra le settimane già modificate (dal 2025 al 2035). Il riepilogo della settimana mostra l'anno.
- Calendario: la nota di un'ora si legge passando sull'icona accanto all'orologio, e il riquadro di un'ora è più ordinato.

### Correzioni

- Cambiando la materia di una lezione si può scegliere qualunque materia, anche senza lezioni.
- Tolta dai dettagli della lezione la riga Cartella.
- La diagnostica dell'app trova macparakeet-cli installato con Homebrew.
- Nel pannello Verifica e Chiedi dei dettagli le formule e la formattazione si vedono correttamente, e il pulsante per espandere la citazione è allineato.
- Le evidenziazioni fatte prima dell'aggiornamento restano al loro posto anche vicino alle formule.
- Le versioni di una lezione occupano meno spazio e ripristinarle non costringe a rileggere i materiali.
- Modificare un'ora del calendario non la allunga alle settimane in cui non c'era.

## 4.3.1b1 — 2026-10-17

### Novità

- Sul Mac con Apple Silicon, `rt -u` propone di passare all'app con un sì. Puoi farlo anche con `rt app install`: lezioni, configurazione e chiavi restano in `~/.rt`.
- La vecchia cartella resta al suo posto, ma i suoi comandi `rt` passano all'app, anche per vedere la versione e aggiornare. Se l'app manca, RT avvisa e si ferma per proteggere i dati.
- Se hai ancora un `rt web` acceso nel terminale, RT ti chiede di fermarlo prima del passaggio. Se usi una beta più recente dell'app, aspetta la prossima stabile per evitare di aprire i dati con una versione vecchia.
- L'app apre RT nella sua finestra, già autenticata, invece che nel browser. Chiudere la finestra lascia RT acceso in background; **Esci da RT** nel menu lo spegne.
- Il menu dell'app raccoglie aggiornamenti, cartella dati, registri, backup, diagnostica e **Apri nel browser**.
- Su Windows sparisce la finestra nera del terminale: il server di RT gira nascosto.

## 4.3.0 — 2026-10-17

### Cambiamenti

- Tolta la mini app di Telegram: lo studio e il recall dal telefono passano dalla web app.
- Tolta la vecchia interfaccia Gradio (`rt web --legacy`), già deprecata: la web di RT è quella che si apre con `rt web`.
- Telegram serve solo alle notifiche nella tua chat personale: lezione pronta, decisione da prendere, errore. Si configura in Impostazioni › Telegram (token del bot, /start, Collega la chat). Niente più gruppi, topic, ripassi o revisione su Telegram, e niente più servizio del bot: `rt service install` (eseguito anche dall'aggiornamento) toglie quello vecchio.
- Il terminale serve per i comandi: revisione, ripasso e configurazione si fanno nella web app. Tolti `rt config` e le schermate interattive di `rt review` e `rt recall`; `rt run` si ferma su scaletta e issue da valutare e le decisioni si prendono nella web (`--auto-accept` per accettarle dal terminale).
- Meno dipendenze da installare (python-telegram-bot, Telethon, Textual, questionary).

### Novità

- Nuovo motore di trascrizione Parakeet ONNX: lo stesso modello Parakeet v3, sulla CPU, anche su Windows e Linux. Sul Mac resta consigliato macparakeet; Parakeet ONNX è la seconda scelta. Il modello si scarica alla prima trascrizione (circa 700 MB).
- ffmpeg non va più installato a parte: se manca, RT usa quello incluso.
- Su Windows funzionano i lock dei file, i nomi delle lezioni e la resa delle slide PowerPoint (con LibreOffice, se installato).
- RT si installa come un'app: un .dmg per il Mac (Apple Silicon) e un setup per Windows, con tutto incluso (niente Homebrew, Python o terminale). Si apre con un doppio clic e apre la web app nel browser.
- L'app si aggiorna da Impostazioni › Info › Aggiornamenti, solo alle versioni stabili. Le beta si scaricano a mano dalla pagina delle release.
- Se la porta 8765 è occupata da un altro programma, l'app ne sceglie una libera e la ricorda: niente più avvio fallito.

### Dalle beta 4.2.6

- Arricchimento › Media: tutte le pagine e le foto delle fonti, raggruppate per fonte, da inserire nel testo (anche a strisce), trascinare, ritagliare o collocare in automatico. "Solo pagine" divide PDF e foto senza modelli e senza costi.
- PDF e foto aggiunti in Arricchimento e immagini dal web finiscono nelle sottounità pertinenti; i materiali guidano la rielaborazione sottounità per sottounità.
- Domande: il numero diventa un tetto ("Fino a"), niente ripetizioni fra i tipi, varianti verificate degli esercizi, controlli automatici che scartano le domande rotte e un avviso finale con il riepilogo. Le "Regole dai voti" in Impostazioni › Domande si ricavano dai tuoi voti e si modificano a mano.
- Audio più leggero: le registrazioni si salvano in m4a, più audio caricati insieme diventano una sola fonte (Unisci) e "Alleggerisci l'audio delle lezioni" libera spazio sulle lezioni vecchie.
- Import più comodo: trascini i file su qualunque punto della finestra, il caricamento continua anche chiudendo l'import (lo segui nella pagina Job), e dal Calendario un'ora senza lezione apre l'import già impostato.
- Si possono scaricare solo le fonti di una o più lezioni; togliere una fonte chiede conferma e si può rimettere com'era.
- Chiedi e Verifica mostrano titoli, elenchi e formule, e sul computer i popup si spostano e si ridimensionano. Formule LaTeX anche per le reazioni chimiche.
- Varie correzioni su miniature, player delle lezioni unite, iPhone e menu del clic destro.

## 4.2.6b5 — 2026-10-16

### Novità

- In Arricchimento › Media della lezione vedi tutte le pagine e le foto delle fonti, raggruppate per fonte, con l'unità in cui compaiono o “non usata”. Puoi selezionarne una, un intervallo con Maiusc o tutte, e inserirle nel testo al punto del cursore (più pagine diventano una striscia), trascinarle nel testo, collocarle in automatico solo quelle scelte o toglierle dal testo lasciandole nei media.
- Ogni miniatura ha l'icona Ritaglia: il ritaglio si salva come nuova immagine (“Pag. N · ritaglio K”) oppure sostituisce la pagina nel testo, dopo una conferma che dice in quali unità compare.
- Aggiungendo PDF o foto puoi scegliere “Solo pagine”: il file viene diviso in pagine nei media, senza modelli e senza costi, e le collochi quando vuoi.
- Le registrazioni unite hanno una riga compatta con durata totale, chip delle parti e barra proporzionale; aprendo il chip, nomi e durate usano tutta la larghezza del pannello anche sul telefono.
- Le risposte e le correzioni di Chiedi/Verifica mostrano titoli, grassetti, elenchi e formule; il contenuto passa dallo stesso renderer sicuro dei documenti.
- Sul computer i popup Chiedi e Verifica si spostano e si ridimensionano, possono allargarsi a pannello e mantengono il campo d’invio visibile mentre la risposta scorre. Invio manda la richiesta, Maiusc+Invio va a capo.
- La collocazione delle pagine confronta i passaggi pertinenti del parlato e verifica che il contenuto sia didattico. Ogni pagina va nel punto più adatto, con una soglia iniziale più permissiva.
- La rielaborazione e le correzioni di Verifica usano formule LaTeX, anche per le reazioni chimiche, leggibili nell’editor, nella lettura e nello Studio.

### Correzioni

- Trascinando PDF o foto con il pannello Arricchimento aperto, il pannello si illumina e il rilascio apre il caricamento dei media, invece del riquadro di import di una nuova lezione.
- Miniature e immagini nel testo si vedono intere, senza tagli, anche quando sono molto larghe o molto alte.
- Su iPhone il foglio Chiedi/Verifica resta sopra la barra delle sezioni e la tastiera; la maniglia sceglie tre altezze e le risposte lunghe aprono il foglio a piena altezza.
- Nel testo il clic destro apre sempre il menu di RT, anche senza selezione e con ctrl+clic su Mac; ⌥ + clic destro apre il menu del browser.
- Le sottolineature di Verifica e Chiedi compaiono solo con il pannello delle note aperto; nello Studio si vede solo la nota del popup aperto.
- Copertine, titoli e pagine quasi vuote senza figure restano fuori dalla collocazione automatica, senza chiamare i modelli; intestazioni e piè di pagina ripetuti non contano come contenuto. Gli schemi con poco testo usano la descrizione visiva.
- Nell’import senza audio il primo documento è già selezionato come fonte principale; togliendolo, la scelta passa al primo rimasto.
- Le istruzioni ai modelli evitano pedici e apici Unicode o HTML nelle formule.

## 4.2.6b4 — 2026-10-15

### Correzioni

- Trascinando un file sulla pagina, il riquadro di import resta visibile finché non lo lasci andare, anche se muovi il file sopra altri elementi.

### Novità

- Puoi scaricare solo le fonti di una lezione (audio unito e ottimizzato, PDF, foto e altri documenti) dal menu Esporta della lezione o, per più lezioni, dalla selezione con “Solo le fonti (zip)”.
- Il pulsante Unisci è un’icona che cambia con lo stato: parti unite in un’unica registrazione o fonti separate.
- Il caricamento dei file di una nuova lezione continua anche se chiudi la finestra di import: lo segui nella pagina Job, puoi annullarlo e avviare altri import, che partono uno dopo l’altro. Finché un caricamento è in corso, chiudere o ricaricare la scheda di RT chiede conferma.

## 4.2.6b3 — 2026-10-15

### Correzioni

- Le ore segnate come seguite senza una lezione si possono scegliere nell’import e collegare a una lezione. Le ore annullate rifiutano il collegamento; eliminare una lezione libera la sua ora senza cambiare lo stato “seguita”.
- In Arricchimento puoi trascinare PDF e foto nel riquadro di caricamento, aggiungendoli ai file già scelti.
- Il caricamento di PDF e foto mostra l’avanzamento durante la lettura e la collocazione delle immagini.

### Novità

- I PDF e le foto aggiunti in Arricchimento si collocano nelle sottounità pertinenti, come i materiali importati. I PDF usano il testo della pagina; la descrizione visiva serve alle pagine senza testo e alle foto. Le immagini già presenti restano al loro posto.
- Le immagini trovate sul web per una sottounità vengono inserite direttamente in quella sottounità.

## 4.2.6b2.1 — 2026-10-15

### Correzioni

- Il player audio è di nuovo visibile nelle lezioni importate con più audio uniti (o con un audio e dei materiali): non trovava l'audio salvato fra le fonti. Le lezioni già importate tornano a funzionare da sole.

## 4.2.6b2 — 2026-10-15

### Correzioni

- Striscia di immagini nell'editor: con molte pagine non allarga più l'editor e la pagina, le miniature scorrono dentro la striscia; sotto la striscia non compare più l'ultima pagina a grandezza piena.
- Pannello Domande: tolta la frase sotto i chip del tipo ("Ogni unità riceve il tipo che Jev le ha consigliato…").
- Le novità della 4.2.6b1 sono di nuovo visibili in Impostazioni (la sezione risultava vuota).

## 4.2.6b1 — 2026-10-15

### Novità

- Domande, numero come tetto: nei popup "Quante" diventa "Fino a". Il modello genera solo le domande che trova utili; se non arriva al numero, RT riprova fino a tre passaggi sulle unità che danno ancora domande nuove. Le domande in più dell'ultimo passaggio restano.
- Domande, niente ripetizioni: il generatore vede le domande già presenti sull'unità di ogni tipo (quiz, mirate, vaste, personalizzate), non solo dello stesso tipo, e cerca altri concetti.
- Domande, varianti degli esercizi: i tipi con "Varianti verificate" riempiono il numero chiesto con varianti che cambiano dati e contesto (es. età e situazione clinica, profumi o farmaci nelle miscele), fino a 5 per chiamata, ciascuna controllata da una verifica indipendente. Non c'è più il limite di 2.
- Domande, controlli senza modello: RT scarta da sé le domande chiaramente rotte (troppo corte o enormi, segnaposto, testo ripetuto, in inglese, quiz con opzioni doppie o risposta giusta molto più lunga, fuori tema, quasi doppioni, varianti con gli stessi numeri). Le valutazioni con esito in contraddizione con le percentuali si riprovano una volta.
- Domande, avviso finale: a fine generazione dice quante ne ha create rispetto al numero e perché si è fermato, per esempio "Generate 6 su 10: il modello non ha trovato altri contenuti utili. 2 scartate dai controlli, 1 variante non ha superato la verifica."
- Regole dai voti: in Impostazioni › Domande, sezione "Regole dai voti", per ogni tipo e materia con voti ci sono al massimo 8 regole ricavate dai voti, modificabili a mano, con numero di voti, data e l'icona Aggiorna ora. Si aggiornano da sole dopo 5 voti nuovi, ma quelle modificate a mano restano finché non premi Aggiorna ora. Interruttori Voti e Controllo prima di salvare, accesi di default: con i Voti spenti spariscono i pulsanti di voto e nei prompt non entrano né esempi né regole. Gli esempi dei voti si scelgono per materia e pertinenza con l'unità.
- Fonti tolte in sicurezza: la × su una fonte in Dettagli chiede conferma (e avvisa se serve Ricostruisci). La fonte resta salvata: se era già usata compare "Hai tolto N fonti già usate" con Ricostruisci e l'icona Rimetti com'era; se non era mai usata non compare nessuna riga. Ripristinare una versione rimette le fonti di quella versione.
- Materiali per sottounità: prima della rielaborazione ogni pagina dei materiali viene confrontata con il parlato delle sottounità (parole significative, senza intercalari) e il classificatore delle immagini conferma a quali appartiene davvero (soglia 0,8, regolabile in Impostazioni › Classificatore). Ogni sottounità riceve solo le sue pagine come contesto, e la fonte principale guida: dai materiali entrano termini, valori, definizioni ed esempi di ciò che il docente tratta. Le lezioni già fatte cambiano solo con Ricostruisci.
- Immagini dei materiali: con la graffetta accesa le pagine assegnate compaiono sotto la loro sottounità (o sotto l'unità se servono a tre o più sottounità), nell'ordine del documento; le immagini aggiunte a mano o dal web restano dopo.
- Striscia di immagini: due o più immagini di fila diventano una striscia di miniature in una riga che scorre di lato, nell'editor, nella lettura e nello Studio, con la freccina per chiuderle tutte. Un clic apre il visore a schermo pieno con frecce, tastiera (← → Esc) e swipe sul telefono. Il markdown esportato resta un'immagine per riga.
- Audio leggero: ogni registrazione aggiunta (anche con i materiali o da Aggiungi fonte) si salva in m4a; il wav non si tiene.
- Unisci: più audio caricati insieme diventano una sola fonte, con l'elenco delle parti e la loro durata sotto il nome in Fonti. Il bottone Unisci (acceso di default) sta nella riga delle parti dell'import e in Aggiungi fonte; spento, restano fonti separate.
- Alleggerisci: in Impostazioni › Spazio e cache, "Alleggerisci l'audio delle lezioni" mostra quanto spazio si libera e, dopo la conferma, converte i vecchi wav e flac e cancella gli audio uniti che non servono più, senza rifare trascrizioni e senza rompere le versioni.
- Calendario: in un'ora senza lezione c'è l'icona + che apre l'import con quella data e quell'ora già scelte; a import finito la lezione è collegata.
- Import: l'ora scelta si distingue meglio (bordo pieno), le altre hanno la barretta grigia.
- Trascinamento: si possono trascinare audio, materiali o .zip su qualunque punto della finestra; compare "Rilascia per importare" e si apre l'import con i file già caricati.

## 4.2.5 — 2026-10-14

### Novità

- Nuova pagina Calendario con l'orario delle lezioni: settimana tipo modificabile, stato e nota di ogni ora, riepilogo con le ore da recuperare. Una lezione registrata si collega da sola alla sua ora; in modifica un clic su un'ora ne cambia i dati, e il docente compare nel blocco.
- Import in un solo riquadro: audio, PDF, foto e PowerPoint insieme, separati da RT; le ore del calendario del giorno compaiono come scelte rapide.
- Lezioni che crescono nel tempo: in Dettagli › Fonti si aggiungono parti di registrazione, appunti o materiali anche giorni dopo, poi Estendi o Ricostruisci. Le ultime cinque versioni si ripristinano, e anche il ripristino si annulla.
- I materiali aiutano la rielaborazione come contesto e, con la graffetta, le loro pagine vengono allegate alle unità. Si può creare una lezione solo dai materiali.
- La rielaborazione tiene il filo delle unità già scritte, con le parti ripetute del prompt in cache.
- Chip Consigliato nel pannello Domande, sezione Materie in Impostazioni, ricerca web con fonti nella verifica contestuale (spenta di default).
- Linea sottile che segue l'audio accanto al testo, pannelli laterali staccati dal bordo con apertura animata.
- Accesso di sola lettura per assistenti come Open WebUI, con chiave separata.
- Sul computer le frecce mandano avanti e indietro la registrazione di 5 secondi.
- Verifica con LLM: avviso a tempo con Annulla, "Accetta tutte" e Annulla nell'intestazione, Ascolta a icona.

### Correzioni

- Il pannello aperto non copre più il testo con la finestra stretta; opzioni lunghe e menu non escono più dai pannelli.
- Le Fonti non si svuotano più aprendo Dettagli durante la trascrizione.
- Il Calendario si apre anche se le sue tabelle erano state create da una versione di prova.

## 4.2.5b2.2 — 2026-10-13

### Correzioni
- Aprendo Dettagli mentre una lezione nuova veniva trascritta, le registrazioni sparivano dalle Fonti e compariva "la lezione va ricostruita" anche senza aver cambiato niente. Ora le Fonti mostrano sempre l'audio, e le lezioni già colpite si sistemano da sole.

## 4.2.5b2.1 — 2026-10-13

### Novità
- Calendario: in modalità modifica un clic su un'ora apre i suoi dati (materia, inizio, fine, docente) e li salva, solo per questa settimana o per la settimana tipo da questa settimana in poi.
- Nei blocchi del calendario il docente compare in piccolo sotto l'orario.
- Pagina della lezione sul computer: le frecce mandano avanti e indietro la registrazione di 5 secondi ovunque nella pagina (non mentre scrivi). Per cambiare lezione si passa col mouse accanto al titolo; sul telefono resta lo swipe.
- Verifica con LLM: dopo una decisione compare per 5 secondi un avviso dal basso con Annulla; l'ultima decisione si annulla anche dopo, dall'icona in cima al pannello. "Ascolta da" è diventato un pulsante a icona accanto ad accetta e mantieni.
- Verifica con LLM: nuova icona "Accetta tutte" in cima al pannello per accettare con una conferma tutte le correzioni da decidere; l'icona Annulla le riporta tutte da decidere.

### Correzioni
- Con la finestra più stretta il pannello aperto non copre più il testo della lezione: il testo si stringe accanto al pannello, e anche il lettore audio.
- "Riesegui con opzioni" in Dettagli e "Cerca immagini sul web" in Arricchimento si aprono in un popup: i titoli lunghi delle unità non escono più dal pannello.
- I menu ⋯ delle fasi e delle domande e "Aggiungi fonte" non vengono più tagliati in fondo al pannello.
- Errori, correzioni e nomi lunghi vanno a capo invece di allargare il pannello.

## 4.2.5b2 — 2026-10-13

### Novità
- Import in un solo riquadro: trascini insieme audio, PDF, foto e PowerPoint e RT li separa da solo. Le parti audio si riordinano trascinandole; senza audio la stellina sceglie il materiale che fa da filo della lezione.
- Le ore del calendario del giorno compaiono nell'import come scelte rapide: un clic compila materia, docente e ora e collega la lezione a quell'ora.
- I materiali aiutano la rielaborazione come contesto; con la graffetta accesa le pagine più legate a un'unità vengono allegate come immagini. Si può anche creare una lezione solo dai materiali.
- In Dettagli la nuova sezione Fonti: aggiungi parti di registrazione, appunti o materiali anche giorni dopo, poi scegli Estendi o Ricostruisci. Spostare parti già usate o cambiare la fonte principale chiede conferma e si può rimettere com'era.
- Versioni della lezione: le ultime cinque si ripristinano da Dettagli, e anche il ripristino si annulla. Evidenziazioni, note e domande non vengono mai cancellate; quelle nate prima di un cambiamento dell'unità hanno una piccola icona.
- Nel pannello Domande il chip Consigliato genera per ogni unità il tipo che Jev le ha consigliato.
- Nuova sezione Materie in Impostazioni: si aggiungono anche materie senza lezioni, che compaiono in import, calendario e tipi di domanda.
- La verifica contestuale può cercare sul web con SearXNG e mostrare le fonti con i link (interruttore in Impostazioni › Lavorazione, spento di default).
- Mentre ascolti l'audio, una linea sottile accanto al testo segue il parlato dell'unità.
- Pannelli laterali staccati dal bordo, con angoli arrotondati e apertura animata; il contenuto resta lo stesso.
- Accesso di sola lettura per assistenti come Open WebUI: chiave separata in Impostazioni › Accesso, ricerca nel testo delle lezioni e guida per collegarlo.

### Correzioni
- In Dettagli i pulsanti Classificatore e Verifiche e domande non escono più dal pannello.

## 4.2.5b1.1 — 2026-10-12

### Correzioni
- Il Calendario non si apriva ("Errore interno del server") se le sue tabelle erano già state create da una versione di prova: ora il database viene completato all'avvio.

## 4.2.5b1 — 2026-10-12

### Novità
- Nuova pagina Calendario, nella barra laterale sotto Lezioni (che ha una nuova icona) e nella barra in basso sull'iPhone. Mostra la settimana sul Mac e il giorno sull'iPhone, con l'orario delle lezioni colorato per materia.
- L'orario si scrive una volta come settimana tipo e si modifica con la matita: solo questa settimana, oppure la settimana tipo da questa settimana in poi. Le settimane passate restano come erano.
- Ogni ora ha uno stato (da seguire, seguita, non seguita, da saltare, annullata) e una nota; il menu del giorno segna tutto il giorno in un colpo. Il riepilogo della settimana è nel bottone ⓘ, con le ore da recuperare.
- Una lezione registrata con la stessa data, ora e materia si collega da sola alla sua ora e la segna come seguita; dal popup dell'ora si può collegarne o scollegarne una a mano.
- La rielaborazione tiene il filo delle unità già scritte prima di quella in corso, anche quando rigeneri una sola unità, senza passare al modello il trascritto delle unità successive. Le parti ripetute del prompt restano in cache, così le unità successive costano meno.
- Prime basi per le lezioni che crescono nel tempo (aggiungere audio o appunti a una lezione esistente): i comandi arrivano nella prossima beta.

## 4.2.4 — 2026-10-12

### Novità

- Nello Studio arrivano Verifica (V) e Chiedi (C): selezioni un passaggio e chiedi se è corretto o di spiegartelo; le correzioni si applicano con un clic e si annullano. In Dettagli il pannello "Verifiche e domande" raccoglie risposte e passaggi per unità.
- Tipi di domanda personalizzati per materia, creati in Impostazioni › Domande o copiati dalla galleria (Caso clinico, Esercizio, Query SQL), da provare su un'unità e scambiare come file JSON.
- Pannello Verifica nuovo: un solo elenco di unità con la gravità delle issue, ✓ e ✗ per decidere, Annulla e "Mostra decise". Le unità già verificate si decidono mentre la verifica continua.
- Il documento finale e gli Errori concettuali si aggiornano da soli dopo ogni decisione o modifica a mano.
- "Verifica questa parte" nel menu contestuale dell'editor verifica solo il testo selezionato.
- Modalità zen nello Studio, linguetta e frecce per passare alla lezione vicina, swipe su iPhone.
- Classificatore unico nelle Impostazioni, con modalità e modello per ciascun job, e pannello Classificatore a griglia con una riga per tipo di domanda.
- Novità delle versioni in Impostazioni › Info, con le voci da spuntare.

### Correzioni

- Una decisione non fa più ripetere la verifica dell'unità e le correzioni si applicano solo al passaggio giusto.
- Il ripasso riprende per prime le domande senza risposta.
- Qualità ASR mostra tutti i tratti incerti, con ascolto del solo tratto e "Ho controllato".
- Menu a icona interi nello schermo anche sul telefono; colori Irlen leggibili nel tema scuro.

### Cambiamenti

- Caso ed esercizio diventano tipi personalizzati modificabili: le vecchie domande di questi tipi vengono tolte.
- Le lezioni esistenti passano al nuovo formato della verifica alla prima apertura, senza chiamate al modello.
- Tasti dello Studio: Z zen, D domande, E evidenziatore, G gomma, ⇧E colore.

## 4.2.4b3 — 2026-10-12

### Novità

- Nello Studio arrivano Verifica (V) e Chiedi (C): selezioni un passaggio e chiedi se è corretto o di spiegartelo. Se la verifica trova un errore puoi applicare la correzione con un clic e annullarla dal messaggio in basso.
- I passaggi verificati o chiesti restano sottolineati nello Studio e nell'editor. In Dettagli il pannello "Verifiche e domande" li raccoglie per unità, con le risposte, "Vai all'unità" ed Elimina.
- Tipi di domanda personalizzati: in Impostazioni › Domande crei tipi per materia (o li copi dalla galleria, per esempio Caso clinico, Esercizio, Query SQL), li provi su un'unità senza salvare niente e li scambi come file JSON.
- Il Classificatore mostra una riga per ogni tipo della materia, con "Presente" o "Nessuno". Il tipo consigliato, Genera e il ripasso propongono i tipi personalizzati trovati nell'unità.

### Cambiamenti

- Caso ed esercizio non sono più tipi fissi: le vecchie domande di questi tipi vengono tolte e, nelle materie dove c'erano, Caso clinico ed Esercizio diventano tipi personalizzati modificabili.
- Le domande dei tipi eliminati restano consultabili nello storico sotto "Tipo eliminato".

### Correzioni

- Il ripasso riprende per prime le domande lasciate senza risposta; una domanda conta come risposta quando vedi la soluzione o la valutazione. I due pulsanti in fondo rimettono in gioco tutte le risposte oppure solo le sbagliate.
- I menu a icona escono dai pannelli e restano interi nello schermo, anche sul telefono.
- Qualità ASR mostra tutti i tratti incerti, con confidenza, parole sottolineate e ascolto del solo tratto; "Ho controllato" chiude l'avviso senza cambiare il testo.
- "Testo cambiato" ora lo decide il server sul testo salvato: puoi chiudere l'issue o verificare di nuovo l'unità.
- "Riesegui" parte subito, senza conferma. "Esegui senza classificatore" verifica una lezione o un'unità, anche esclusa.
- L'icona dell'ordine della verifica cambia: orologio per l'ordine cronologico, triangolo per la gravità.
- Nelle Novità puoi spuntare le voci già lette.
- Le motivazioni delle correzioni sono chieste in frasi complete.

## 4.2.4b2 — 2026-10-11

### Novità

- Pannello Verifica nuovo: un solo elenco di unità con la gravità delle issue, le issue dentro la loro unità, ✓ per accettare e ✗ per mantenere, Annulla nel messaggio in basso e "Mostra decise" per rivederle.
- Mentre la verifica lavora, le unità già finite si possono decidere subito; fino a quattro unità vengono verificate in parallelo.
- Il documento finale e gli Errori concettuali si aggiornano da soli dopo ogni decisione, annullamento o modifica a mano: non serve più "Ricostruisci il documento".
- "Verifica questa parte" nel menu contestuale dell'editor: verifica solo il testo selezionato e un avviso in basso porta all'unità nel pannello.
- La verifica riceve il contesto della lezione (titolo, materia, docente, argomenti e scaletta) e propone sempre la sostituzione esatta del passaggio.
- Nei costi delle chiamate si vedono i token letti dalla cache del prompt, al loro prezzo quando è noto.

### Correzioni

- Una decisione non fa più ripetere la verifica dell'unità.
- Le correzioni si applicano solo al passaggio giusto della propria unità, anche quando la stessa frase compare più volte; quelle che non si ritrovano più restano "da riconfermare".
- Un rifiuto resta valido anche se una verifica successiva cita lo stesso passaggio con parole diverse.
- Verifiche e decisioni contemporanee non si sovrascrivono più a vicenda.
- Le decisioni si vedono subito nel pannello, senza ricaricare tutta la lezione.
- Colori Irlen leggibili anche nel tema scuro, in zen e nella lettura veloce.
- Colori del pannello Classificatore più saturi e bordo della selezione non più tagliato.

### Cambiamenti

- Le lezioni esistenti vengono aggiornate al nuovo formato alla prima apertura, senza chiamate al modello e senza cambiare il testo.
- Le issue senza citazione ritrovabile nel testo si possono solo rifiutare.
- La build non rinomina e non sposta più la cartella della lezione; `rt build` resta disponibile.
- "Verifica e Chiedi" nello Studio arriva nella prossima beta.

## 4.2.4b1 — 2026-10-09

### Novità

- Modalità zen nello Studio, con barra a scomparsa e filtro Irlen condiviso con la lettura veloce.
- Linguetta per passare alla lezione precedente o successiva dello stesso giorno o della stessa materia.
- Cambio lezione dai lati del titolo e con swipe su iPhone, anche per le lezioni non ancora rielaborate.
- Classificatore unico nelle Impostazioni, con modalità e modello personalizzabili per ciascun job.
- Pannello Classificatore a griglia, con correzioni manuali e classificazione delle unità cambiate.
- Novità delle versioni consultabili in Impostazioni › Info.

### Correzioni

- Le scorciatoie dello Studio conservano la posizione nel testo, anche tornando dal ripasso.
- Le frecce per cambiare lezione rispettano editor, campi, menu, selezioni e player audio.
- Ridotte le letture ripetute e le chiamate del classificatore; cache per prefiltro e deriva.

### Cambiamenti

- Tasti dello Studio: Z per la zen, D per le domande, E per l'evidenziatore, G per la gomma e ⇧E per il colore.
- Le impostazioni esistenti del classificatore vengono migrate automaticamente.
- Le note delle release GitHub provengono da questo changelog, incluso negli aggiornamenti con rt -u.

Per le versioni precedenti: [release di GitHub](https://github.com/atturk/rt/releases).
