# Problemi

I messaggi d'errore più comuni, gli strumenti per capire cosa succede e come mandare una segnalazione.
I problemi di una sola schermata sono in fondo alla sua pagina.

## Messaggi del servizio di IA

Compaiono nella lezione, in **Lavorazioni** e nei pannelli. Dopo l'uscita premi **Riprova**: le unità già completate restano salvate e RT rifà solo quelle mancanti.

| Messaggio | Cosa fare |
| --- | --- |
| La chiave API del servizio di IA manca o non è valida | Controlla o reinserisci la chiave in **Impostazioni › Modelli e connessioni** |
| Credito insufficiente sul servizio di IA | Ricarica il credito sul sito del fornitore |
| Il servizio di IA ha ricevuto troppe richieste | Aspetta qualche secondo e riprova |
| Il servizio di IA è momentaneamente non disponibile | Riprova tra poco |
| Il modello non ha risposto in tempo / Connessione al modello interrotta | Controlla la connessione a internet e riprova |
| Il modello ha rifiutato la risposta per i filtri di sicurezza | Riprova, o scegli un altro modello per quella fase |
| La risposta del modello era troppo lunga ed è stata interrotta | Riprova, o scegli un altro modello |
| Il modello non ha restituito una risposta valida | Riprova, o scegli un altro modello |
| Manca il servizio di IA o il modello per questa operazione | Scegli il modello in **Impostazioni › Modelli e connessioni › Modelli per fase** |

Il modello di ogni fase si cambia in **Impostazioni › Modelli e connessioni › Modelli per fase**.

## Messaggi della trascrizione

| Messaggio | Cosa fare |
| --- | --- |
| Serve internet la prima volta per scaricare il modello di trascrizione | Collegati a internet. L'avanzamento è in **Impostazioni › Lavorazione delle lezioni › Componenti** |
| Non riesco a leggere l'audio «…» | Il file è rovinato o in un formato non accettato: esportalo di nuovo in .m4a o .mp3 |

## RT non si apre

- **La schermata di avvio resta ferma.** La prima apertura dopo l'installazione richiede circa un minuto. Premi **Dettagli** per vedere a che punto è.
- **La schermata di avvio mostra un errore.** Premi **Copia diagnostica** e incolla il testo in una segnalazione (vedi sotto).
- **Il Mac non apre RT o dice che è danneggiato.** Vedi [Installazione](/guida/installazione).
- **La finestra di RT mostra la pagina di accesso.** Di solito RT rientra da solo. Se resta lì, chiudi RT e riaprilo (su Windows: **Esci da RT** dall'icona vicino all'orologio). Lezioni e impostazioni non si perdono.

## Strumenti in Impostazioni › Avanzate

| Strumento | A cosa serve |
| --- | --- |
| **Diagnostica › Esegui** | Controlla cartella dati, spazio libero, database, file delle lezioni, trascrizione e connessione locale. Mostra «Tutto a posto» o l'elenco dei problemi, e salva `diagnostica.txt` nei registri |
| **Controlla permessi** | Apre **Permessi di RT**: per ogni permesso di sistema lo stato e **Apri impostazioni di sistema** |
| **Mostra registri** | Apre la cartella dei registri (log) |
| **Copia registri** / **Salva registri** | Copia negli appunti o salva in un file le ultime 12 ore dei registri, senza chiavi né token. Non sono anonimizzati |

Per i registri di una sola lezione usa **Copia log** nel pannello [Dettagli](/guida/dettagli).

### Permessi di RT

| Permesso | Sistema | Serve per |
| --- | --- | --- |
| Microfono | Mac, Windows | Rispondere a voce nel ripasso e dettare nella Chat |
| File e cartelle | Mac | Leggere la cartella delle lezioni, se è in Scrivania o Documenti |
| Automazione → Keynote | Mac | Convertire le .pptx con Keynote quando manca il convertitore |
| Elementi in background | Mac | Finire i job quando chiudi la finestra |
| Portachiavi | Mac | Custodire le chiavi dei fornitori e l'accesso a RT |
| Rete locale / Firewall di Windows | Mac, Windows | Aprire RT da telefono o tablet sulla stessa Wi‑Fi |

## Segnalare un bug o un'idea

Apri **Impostazioni › Bug e feedback** e scegli **Segnala un bug** oppure **Proponi una funzione**.

### Segnala un bug

1. Premi **Salva il file**. RT salva un archivio `rt-segnalazione-….zip` con un solo file di testo, `registri.txt`: i registri delle ultime ore e le informazioni di sistema. Accanto al pulsante vedi il nome del file e quante ore contiene.
2. Premi **Apri il modulo**. Il modulo si apre nel browser, con «Segnalare un Bug» già scelto e versione, sistema e canale di RT già compilati.
3. Scrivi un titolo, scegli il tipo di problema, descrivi cosa stavi facendo e cosa è successo. Aggiungi qualche screenshot se aiuta e trascina lo `.zip` nel campo del file.

L'archivio resta sotto i 9 MB, il limite del modulo: se i registri sono lunghi RT include meno ore (12, 6, 3 o 1).

### Proponi una funzione

Apre il modulo con «Feature Request» già scelto. Non crea nessun file.

Cosa contiene lo `.zip` e cosa no: [Privacy › Segnalazioni di bug e idee](/guida/privacy#segnalazioni-di-bug-e-idee).
