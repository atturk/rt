# Dati e backup

Dove RT tiene le tue lezioni, i file che crea e come rimettere tutto a posto.

## La cartella dati

RT salva tutto in una cartella sul tuo computer: database, audio e immagini, impostazioni, registri e backup.

| Sistema | Percorso |
| --- | --- |
| Mac | `~/Library/Application Support/RT` |
| Windows | `%LOCALAPPDATA%\RT` |

Il percorso esatto è in **Impostazioni › Info e aggiornamenti › Cartella dati**. Per aprirla: **Impostazioni › Avanzate › Apri cartella dati**.

Non spostare né rinominare i file a mano: le lezioni stanno nel database, non in cartelle da aprire.

## I file di RT

| File | Cosa contiene | Come lo crei | Come lo apri |
| --- | --- | --- | --- |
| `.rt` | Una lezione: fonti, testi, scaletta e immagini. Con **Includi lo stato di studio** anche lo stato delle unità | **Esporta › Lezione .rt**, dalla lezione o dalla selezione in **Lezioni** | Trascinalo sulla finestra o aprilo con un doppio clic: si apre **Nuova lezione** con **Importa** |
| `.rtdb` | Tutta la collezione: lezioni, database, calendario e impostazioni, **senza le chiavi** | **Impostazioni › Avanzate › Esporta tutto** | Doppio clic, oppure **Impostazioni › Avanzate › Importa** |
| `.rtcal` | L'orario settimanale | **Calendario**, nelle impostazioni in alto a destra | Doppio clic: si apre l'anteprima dell'orario |

Con più lezioni selezionate, **Esporta › Lezione .rt** salva un `.zip` con un `.rt` per ogni lezione.
Per importare un `.rt` e per scegliere cosa fare con una lezione che hai già, vedi [Lezioni](/guida/lezioni).

## Backup completo

**Impostazioni › Avanzate › Backup completo › Crea backup** salva una copia di database, audio, immagini, impostazioni e chiavi cifrate.

- Il backup finisce in `backups` dentro la cartella dati. RT tiene gli ultimi 5.
- Audio e immagini già salvati in un backup precedente non vengono copiati di nuovo: il secondo backup è più veloce.
- Alla fine premi **Salva una copia…** per salvare un `.rtdb` dove vuoi, per esempio su un disco esterno o nel cloud.

> [!WARNING]
> Il backup sta sullo stesso disco delle lezioni: se il disco si rompe, perdi anche il backup. Salva sempre una copia altrove.

Le chiavi API nel backup sono cifrate. A backup finito il riquadro mostra la chiave che le apre: premi **Copia chiave** e salvala fuori dal computer, per esempio in un gestore di password.

Se importi il backup su un altro computer, RT te la chiede: incollala e premi **Usa chiave**. Se non ce l'hai, le lezioni ci sono tutte e reinserisci solo le chiavi API in **Impostazioni › Modelli e connessioni**.

## Esporta tutto e Importa

**Esporta tutto** chiede dove salvare e crea un `.rtdb` senza chiavi. Se hai lezioni create con una versione molto vecchia di RT, prima chiede di spostarle nel database.

**Importa** accetta solo un `.rtdb` creato da **Esporta tutto** o da **Salva una copia…**. Non serve per le singole lezioni.

> [!WARNING]
> **Importa** sostituisce tutte le lezioni, il database e il calendario attuali. Prima di confermare leggi la data e la versione della collezione nel messaggio.

I dati sostituiti non vengono cancellati: RT li sposta in `backups/prima-del-ripristino-<data>` e li tiene 30 giorni (l'ultima di queste cartelle resta sempre). Alla fine premi **Riavvia RT**.

## Spostare RT su un altro computer

1. Sul vecchio computer: **Impostazioni › Avanzate › Esporta tutto**.
2. Installa RT sul nuovo computer.
3. Apri il `.rtdb` con un doppio clic e conferma.
4. Dopo il riavvio inserisci di nuovo le chiavi in **Impostazioni › Modelli e connessioni**.

Se invece copi a mano tutta la cartella dati, al primo avvio RT aggiorna da solo i percorsi delle lezioni. Prima salva il database in `backups/prima-del-riallineamento-<data>.db`.

## Backup prima degli aggiornamenti

Prima di ogni aggiornamento RT salva da solo un backup leggero in `backups/prima-aggiornamento`.
Contiene il database e i testi delle lezioni, non audio, immagini e PDF. RT tiene gli ultimi 5.
Se questo backup non riesce, per esempio perché il disco è pieno, l'aggiornamento non parte.

Se dopo un aggiornamento qualcosa non torna nelle lezioni:

1. Apri **Impostazioni › Avanzate › Ripristina pre-aggiornamento** e premi **Ripristina**.
2. Conferma. RT usa sempre il backup più recente.
3. RT mette da parte i dati attuali e si riavvia. Audio e immagini restano come sono.

Il ripristino riporta i dati, non la versione del programma: per tornare a una versione precedente reinstallala (vedi [Installazione](/guida/installazione)).

## Se qualcosa non va

- **Trascino un `.rtdb` nella finestra e RT mostra un avviso.** Una collezione non si apre trascinandola: fai doppio clic sul file oppure usa **Impostazioni › Avanzate › Importa**.
- **«Per importare una collezione usa un file creato con «Esporta tutto»».** Hai scelto un `.rt` o un `.zip` di lezioni: importalo da **Nuova lezione**.
- **«Un trasferimento è già in corso».** Aspetta che finisca il backup, l'esportazione o l'importazione in corso.
- **«Nessun backup trovato prima di un aggiornamento».** RT non ha ancora fatto aggiornamenti su questo computer.
- **Dopo un'importazione le lezioni non partono.** Mancano le chiavi: inseriscile in **Impostazioni › Modelli e connessioni**.
- **Hai importato la collezione sbagliata.** I dati di prima sono in `backups/prima-del-ripristino-<data>` nella cartella dati. Non cancellarla e scrivi da **Impostazioni › Bug e feedback** prima che passino 30 giorni.
