# Ripasso

Una domanda alla volta sulle tue lezioni: rispondi, il modello corregge, passi alla prossima. Le domande si creano e si gestiscono nel [pannello Domande](/guida/domande).

## Da dove parte

| Dove | Pulsante | Domande |
| --- | --- | --- |
| Pannello **Domande** della lezione | **Ripassa** | Tutte quelle da porre della lezione |
| Pannello **Domande**, dopo una selezione | **Ripassa solo queste** | Solo quelle scelte |
| Barra laterale | :icona-brain: **Ripasso di oggi** | Quelle in scadenza, anche di lezioni diverse |
| Elenco delle lezioni, dopo una selezione | **Ripasso sulle lezioni selezionate** | Quelle di tutte le lezioni scelte |
| Studio | **Domande su questa unità** (tasto `D`) | Solo quelle dell'unità che stai leggendo |
| [Bussola](/guida/bussola), riga gialla della pausa | :icona-brain: **Mettimi alla prova sulla sessione** | Quelle delle unità della sessione; se non ce ne sono, scegli quali generare |
| Bussola, lezione finita | :icona-brain: **Ripassa la lezione** | Tutte quelle della lezione |

## Ripasso di oggi

Le domande arrivano una dopo l'altra: **Prossima** passa avanti, **Rimanda a domani** la fa ricomparire il giorno dopo. **Termina** o la freccia a sinistra tornano alle lezioni.

La scadenza parte dall'ultima risposta conclusa: 1 giorno se sbagliata, 3 se parziale, 7 se corretta. RT riusa le domande salvate e lascia fuori quelle in attesa di **Verifica**.

### Filtri

:icona-sliders-horizontal: **Apri filtri** mostra a destra i filtri e al centro le domande che corrispondono, di tutte le lezioni.

| Filtro | Cosa sceglie |
| --- | --- |
| **Cerca lezione** | Materia, docente o titolo. |
| **Data** | Il giorno della lezione. |
| **Visibilità** | **Già viste**, **Mai viste** o **Tutte**. Con **Mai viste**, scadenza ed esito non valgono. |
| **Scadenza** | **In scadenza** o **Tutte**. |
| **Esito** | L'ultimo: **Sbagliate**, **Corrette** o **Tutte**. |
| **Cerca domande** | Parole della domanda, delle alternative o della tua risposta. |

Per ripassare le domande trovate accendi **Solo filtrate** e chiudi il pannello: arrivano anche quelle non in scadenza. Con **Solo filtrate** spento, chiudendo torni alle domande di oggi.

Per togliere **Ripasso di oggi** dalla barra e spegnere il calendario, disattiva **Ripasso giornaliero** in **Impostazioni › Domande**.

## Barra in alto

A destra vedi quante domande restano da porre. La freccia a sinistra esce senza chiudere la sessione: la domanda aperta ti aspetta al rientro.

## Tipo di domanda

I chip in cima scelgono il tipo: **Mista**, **Quiz**, **Mirata**, **Vasta** e i tipi personalizzati della materia. RT ricorda l'ultimo tipo usato; la prima volta parte da **Quiz**. Con **Mista** i tipi si danno il turno.

Sopra ogni domanda trovi tipo, unità e numero della domanda; nel ripasso di più lezioni anche il titolo della lezione. L'orologio accanto al testo indica una domanda nata prima dell'ultima aggiunta di fonti.

## Quali domande non arrivano

- Quelle delle unità con avvisi ancora da decidere in **Verifica**. Quando finiscono le altre, RT mostra quante ne aspettano e il link **Apri Verifica**.
- Quelle delle unità che nello Studio hai segnato **Ignorata**.
- Quelle delle unità escluse in **Unità per le domande** (pannello **Domande**).

## Rispondere a un quiz

Il clic su un'alternativa è già la risposta e non si annulla. **Non lo so** conta come risposta sbagliata. In entrambi i casi RT mostra quella giusta.

## Rispondere a una domanda aperta

Scrivi e premi **Rispondi** (`⌘ Invio` su Mac, `Ctrl Invio` su Windows). Con l'icona del microfono (**Rispondi a voce**) registri la risposta oppure con **Carica un audio** scegli un file: la trascrizione appare nel campo (modificabile), poi premi **Rispondi**. Mentre registri, `⌘ Invio` ferma, trascrive e risponde subito. RT trascrive la voce come l'audio delle lezioni e manda al modello solo il testo.

Ogni risposta aperta, anche **Non lo so**, è una chiamata al modello: costa e richiede qualche secondo.

## Esito

Il modello scrive **Giusto.**, **Risposta parziale.** o **Sbagliata.**, tre punteggi (**Correttezza**, **Completezza**, **Attinenza**) e un commento. **Rileggi l'unità** apre lo Studio su quel punto.

Se la risposta va nella direzione giusta ma è incompleta arriva una **Domanda di approfondimento**. Rispondi come alla prima, oppure:

- **Salta**: vedi subito **Cosa mancava**.
- **Non lo so**: il modello spiega la parte mancante nel commento.

Dopo l'approfondimento i punteggi mostrati sono quelli della seconda risposta; la prima resta sotto **Prima valutazione**. Sotto quale percentuale una risposta conta come sbagliata lo decidi in **Impostazioni › Domande**.

## Domande vaste

Sotto la domanda c'è il riquadro chiuso **Punti da toccare**: gli argomenti che una risposta completa deve toccare, mai le risposte. Aprirlo prima di rispondere viene registrato ma non abbassa il voto.

1. Rispondi a tutto quello che sai.
2. RT mostra i punti che mancano e le affermazioni sbagliate.
3. Completa nel campo **Completa la tua risposta…**.

Dopo 3 risposte, o con **Non lo so**, la domanda si chiude. Il voto va da 18 a 30 e lode; sotto 18 è **Insufficiente**. **Le tue risposte** riapre tutti i passaggi.

## Barra in basso

| Pulsante | Cosa succede |
| --- | --- |
| :icona-thumbs-up: **Buona domanda** | RT ne tiene conto per le prossime domande della materia |
| :icona-thumbs-down: **Domanda da scartare** | Non te la ripropone; i motivi sono facoltativi |
| :icona-message-square: **Commenta** | Scrivi cosa non va: il modello riscrive la domanda (una chiamata) |
| :icona-skip-forward: **Salta** | Solo prima di rispondere: la domanda torna fra quelle da porre, ma non subito |
| **Termina** | Chiude la sessione e torna alla lezione |
| **Prossima** / **Fine** | Compare dopo l'esito; **Fine** sull'ultima domanda |

I pollici compaiono solo se in **Impostazioni › Domande** è acceso **Usa i voti per migliorare le domande**.

## Quando le domande finiscono

Accendi **Riepilogo a fine ripasso** in **Impostazioni › Domande › Ripasso**. Il riepilogo è spento all'inizio.

- **Fine** o **Termina** apre **Punti da rivedere**. Per ogni unità trovi l'ultimo esito delle risposte da rivedere e i dubbi aperti sul testo.
- **Rileggi il paragrafo** apre il testo. Usa **Torna al riepilogo**, poi **Torna al ripasso** per riprendere la sessione o **Chiudi ripasso** per uscire.

- **Prova mista**: se ce ne sono ancora di altri tipi.
- **Riproponi le sbagliate** o **Riproponi le risposte**: rimette fra quelle da porre le domande già fatte.
- **Genera**: solo nel ripasso di una lezione, quando non resta nessuna domanda di nessun tipo.

Con **Rifornisci il pool automaticamente** acceso (**Impostazioni › Domande**), RT genera altre domande in background quando ne restano poche: 5 quiz, 3 mirate, 2 vaste. Ogni rifornimento è una chiamata al modello.

## Ripasso di un'unità

Dallo Studio il ripasso resta sull'unità: i chip mostrano quante domande ci sono per tipo e le vaste non ci sono. Finite le domande, **Torna allo studio** riprende la lettura e **Unità successiva** va avanti.

## Le tue risposte

Nel pannello **Domande** l'icona **Risposte** apre lo storico: ogni domanda con i suoi tentativi, dal più recente. I filtri in alto mostrano **Tutte**, **Sbagliate**, **Parziali** o **Corrette**.

## Se qualcosa non va

- **«Nessuna domanda disponibile» ma la lezione ne ha.** Sono di un altro tipo, o delle unità escluse elencate sopra. Prova **Mista**.
- **Non vedo Genera.** Restano domande di altri tipi: si generano dal pannello **Domande**.
- **«Microfono non consentito».** Apri **Impostazioni › Avanzate › Controlla permessi** e consenti il microfono.
- **«Il motore di trascrizione di RT non è pronto».** Scaricalo da **Impostazioni › Lavorazione delle lezioni › Componenti**, oppure rispondi per iscritto.
- **La valutazione non riesce** (per esempio una registrazione senza voce). L'errore resta sotto la domanda: rispondi di nuovo.
