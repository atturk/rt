# Chiavi e costi

RT non ha abbonamenti. Per rielaborare le lezioni usa un servizio di IA che paghi tu, a consumo, con la tua chiave. Questa pagina spiega quale chiave prendere, dove finisce e quanto spendi.

## Cosa si paga

- **Trascrizione: gratis.** Il motore di RT lavora sul tuo computer. Si paga solo se scegli un server di trascrizione esterno.
- **Le fasi con un modello di IA: a consumo**, al servizio che scegli. Sono quelle in **Impostazioni › Modelli e connessioni › Modelli per fase**.
- **Lezione d'esempio: gratis.** È già elaborata e funziona anche senza chiave.

Le fasi della descrizione delle immagini, dell'arricchimento e della **Chat dello Studio** costano solo se le usi.

## Scegliere il servizio

Nella configurazione guidata, e in **Impostazioni › Modelli e connessioni › Nuova connessione**, scegli il **Servizio**:

| Servizio | Cosa sapere |
| --- | --- |
| **OpenRouter** (**Consigliato**) | Un solo conto per i modelli di molti fornitori. I modelli a pagamento richiedono credito caricato. Puoi mettere un limite di spesa sulla chiave. |
| **Google AI Studio** | Ha un livello gratuito con limiti d'uso. Per usarlo molto, si collega la fatturazione dal progetto Google. |
| **DeepSeek** | Senza credito ricaricato la chiave non funziona. |
| **Altro** (**Per esperti**) | Qualsiasi servizio compatibile con le API di OpenAI, anche un server sul tuo computer. Serve il **Base URL**. |

Il **?** accanto a **Chiave API** spiega, passo per passo, come prendere la chiave da quel servizio e apre il sito giusto. Molti servizi mostrano la chiave una volta sola: copiala subito.

> [!TIP]
> Su OpenRouter metti un limite di spesa sulla chiave: così non spendi mai più di quanto decidi.

## Dove stanno le chiavi

- RT salva le chiavi cifrate nella sua cartella dati. La chiave che le decifra sta nel portachiavi del Mac o nel gestore delle credenziali di Windows.
- Dopo averla salvata, RT non mostra più la chiave: si può solo sostituire o eliminare.
- La chiave va solo al servizio a cui appartiene, insieme al testo da elaborare. Cosa esce dal computer è in [Privacy](/guida/privacy).

> [!WARNING]
> Il backup di RT non contiene la chiave che decifra le chiavi. RT la mostra a backup finito: salvala, serve per ripristinare su un altro computer. Senza, reinserisci le chiavi API.

## Gestire le chiavi

In **Impostazioni › Modelli e connessioni › Connessioni** apri una connessione:

- **Aggiungi un'altra chiave**: con più chiavi RT le usa a turno, e passa alla successiva se una finisce il credito o raggiunge i limiti.
- Accanto a ogni chiave: **Prova chiave**, **Sostituisci chiave**, **Elimina chiave**.
- **Modelli e costi**: i prezzi dei modelli in dollari per milione di token (IN entrata, OUT uscita, R ragionamento). Per OpenRouter si compilano da soli (in grigio) e il costo di ogni chiamata è quello addebitato davvero. Per gli altri servizi RT li legge dal servizio quando può; se restano vuoti, RT non stima il costo di quel modello.

## Quanto costa una lezione

Prima di elaborare, RT mostra una stima: «Costo stimato con i modelli attuali: circa X € a lezione (stima)». La vedi in **Modelli per fase**, nella configurazione guidata e nella schermata di benvenuto.

È un ordine di grandezza. RT la calcola su una lezione di 90 minuti con il solo modello della fase **Rielaborazione**, quindi non conta le altre fasi né le lezioni più lunghe. Se RT non conosce il prezzo del modello, scrive «stima non disponibile».

Il costo vero, dopo:

- **Una lezione:** pannello **Dettagli**, riga **Costo**. Con **dettaglio**, la tabella **Costi** divide la spesa per **Fase**, con il numero di **Chiamate**.
- **Più lezioni:** selezionale nell'elenco. Il riquadro **Costo** mostra il totale e la spesa per ora di audio.

I costi veri sono in dollari, come li conteggiano i servizi, per esempio «0,12 $».

Un esempio misurato, con un uso tipico per un semestre: 81 lezioni, 104 ore di audio, 4,26 $ in tutto, circa 0,04 $ per ora di audio. Il totale comprende ogni chiamata all'IA: fasi, domande, arricchimento e Chat dello Studio. La sola rielaborazione di un'ora di lezione costa di solito meno. Il costo dipende dai modelli che scegli.

## Spendere meno

- **Modelli batch.** Su OpenRouter e Google alcuni modelli hanno anche la versione batch: nell'elenco dei modelli di una fase c'è scritto «batch (−50%, risposte entro 24 h)». Costano la metà, ma le risposte arrivano più tardi. RT deve restare acceso in background: **Impostazioni › Aspetto › Chiudendo la finestra con la X**.
- **Un modello per fase.** In **Modelli per fase** puoi tenere un modello più capace per **Rielaborazione** e uno più economico per le altre fasi. Il **Prova** di ogni fase fa una chiamata minima per controllare che il modello risponda.

## Se qualcosa non va

- **«Mancano ancora la chiave e i modelli».** Manca una chiave, oppure una tra **Scaletta**, **Rielaborazione** e **Verifica** è senza modello. Premi **Completa la configurazione**.
- **Prova chiave non riesce.** La chiave è sbagliata, il credito è finito oppure il servizio non risponde. Controlla il credito sul sito del servizio, poi usa **Sostituisci chiave** se serve.
- **Accanto a Connessioni c'è uno scudo giallo.** RT non riesce ad aprire l'archivio cifrato delle chiavi, per esempio dopo aver copiato la cartella dati su un altro computer. Le chiavi salvate prima non si leggono: reinseriscile. Finché lo scudo resta, le chiavi nuove vanno nel file `.env` della cartella dati, non cifrate.
- **La stima dice «stima non disponibile».** RT non conosce il prezzo del modello. Inserisci i prezzi in **Modelli e costi** della connessione, oppure ignorala: il costo vero compare comunque in **Dettagli**.
