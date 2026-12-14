# Risoluzione problemi e FAQ

In questa pagina trovi le risposte ai problemi più comuni e le istruzioni per consultare i registri dell'applicazione.

## Domande frequenti

### La trascrizione o l'elaborazione segnala un errore di rete o di chiave API
- Verifica in **Impostazioni → Modelli e connessioni** che la chiave inserita sia corretta e non scaduta.
- Controlla sul pannello del fornitore (es. OpenRouter, Google AI Studio o DeepSeek) di avere credito residuo attivo sul tuo account sviluppatore.

### L'audio registrato risulta muto o con volume molto basso
- Su macOS e Windows, verifica nelle impostazioni di sistema che RT disponga dei permessi per accedere al microfono.

### L'app si chiude o non si avvia
- Puoi verificare lo stato dell'installazione eseguendo da terminale il comando diagnostico:
  ```bash
  rt doctor
  ```
  Questo comando controlla la cartella dati, i permessi, i modelli e la connessione locale.

## Dove sono i registri (log)

Se hai bisogno di esaminare i dettagli tecnici di un errore, RT scrive i propri registri nella cartella dati di RT:
- Su macOS (app desktop) il percorso predefinito è `~/Library/Application Support/RT/logs/` (da terminale o su Linux è `~/.rt/logs/`).
- Su Windows il percorso predefinito è `%LOCALAPPDATA%\RT\logs\`.
- Puoi aprire direttamente la cartella dei log dall'applicazione tramite **Impostazioni → Avanzate → Mostra registri** (o **Apri cartella dati**; dalla riga di comando con `rt data`).

## Segnalare un bug o un'idea

Da **Impostazioni → Bug e feedback** scegli cosa vuoi fare.

### Segnala un bug
1. Premi **Salva il file**. RT salva un archivio `rt-segnalazione-….zip` con dentro un solo file di testo, `registri.txt`: i registri delle ultime 12 ore e le informazioni di sistema. Accanto al pulsante vedi il nome del file e quante ore contiene.
2. Premi **Apri il modulo**. Si apre nel browser il modulo di segnalazione, con «Segnalare un Bug» già scelto e versione, sistema e canale di RT già compilati.
3. Nel modulo scrivi un titolo, scegli il tipo di problema, descrivi cosa stavi facendo e cosa è successo, aggiungi qualche screenshot se aiuta e trascina lo `.zip` nel campo «File di RT».

L'archivio resta sotto i 9 MB, il limite del modulo: se i registri sono molto lunghi RT ne include meno ore (6, 3 o 1).

### Proponi una funzione
Apre subito il modulo con «Feature Request» già scelto. Non crea nessun file.

### Cosa contiene il file e cosa no
Vedi [Privacy › Segnalazioni di bug e idee](/guida/privacy#segnalazioni-di-bug-e-idee).

Se preferisci gestire i registri da solo, in **Impostazioni → Avanzate** ci sono anche **Copia registri** e **Salva registri**: non sono anonimizzati, ma senza chiavi né token.
