# Calendario

L'orario settimanale delle tue lezioni, dal lunedì al venerdì. Se hai lezione anche nel fine settimana, accendi sabato e domenica nelle [impostazioni](#impostazioni-del-calendario). Lo apri con **Calendario** nella barra laterale.

## Barra in alto

| Pulsante | Cosa fa |
| --- | --- |
| :icona-chevron-left: :icona-chevron-right: **Settimana precedente**, **Settimana successiva** | Settimana precedente o successiva. In vista **Giorno** si sposta di un giorno, in vista **Anno** di un anno. |
| :icona-calendar: **Oggi** | Torna alla settimana di oggi. |
| :icona-calendar-search: **Vai alla settimana** | Apre l'anno accademico (settembre-agosto) settimana per settimana. Clic su una settimana per aprirla. |
| :icona-info: **Riepilogo della settimana** | Ore, ore registrate, ore da saltare e quante ore sono diverse dalla settimana tipo. |
| :icona-pencil: **Modifica orario** | Apre i modi di modifica (vedi sotto). |
| :icona-columns-2: :icona-rows-3: :icona-layout-grid: **Settimana**, **Giorno**, **Anno** | Le tre viste. Con la finestra stretta resta solo **Giorno**. |
| :icona-sliders-horizontal: **Impostazioni** | Vedi [Impostazioni del calendario](#impostazioni-del-calendario). |

In **Vai alla settimana** il colore più intenso vuol dire più ore; una barretta a sinistra segna dove l'orario cambia.

## Settimana tipo e settimane diverse

L'orario parte da una **settimana tipo** che si ripete. Ogni settimana può avere ore aggiunte, tolte o spostate solo per sé: queste ore mostrano il segno **Solo questa settimana**.

Premi **Modifica orario**: la matita si apre in una fila di pulsanti. Da sinistra:

![Pulsanti di Modifica orario](immagini/calendario-modifica.webp)

| Pulsante | Cosa fa |
| --- | --- |
| :icona-copy: **Copia lo stampo di questa settimana** | Vedi [Copiare una settimana](#copiare-una-settimana). |
| :icona-clipboard-paste: **Incolla lo stampo della settimana N** | Come sopra. |
| :icona-calendar-days: **Modifica la settimana tipo in un intervallo di settimane** | La modifica vale solo nelle settimane che scegli. |
| :icona-calendar-sync: **Modifica la settimana tipo, da questa settimana in poi** | Vale da questa settimana in avanti. Le settimane passate restano come erano. |
| :icona-calendar-range: **Modifica solo questa settimana** | Vale solo per la settimana che vedi. La settimana tipo non cambia. |

Premi **Fatto** (✓) quando hai finito.

## Inserire l'orario del semestre

1. Vai alla prima settimana di lezione con **Vai alla settimana**.
2. Premi **Modifica orario** › **Modifica la settimana tipo, da questa settimana in poi**.
3. Clic su uno spazio vuoto della griglia: si apre **Aggiungi ora**. Scrivi **Materia**, **Inizio** e **Fine** (es. 09:00), **Docente** se vuoi.
4. Ripeti per ogni ora, poi premi **Fatto**.

RT propone 2 ore di durata e suggerisce le materie e i docenti che conosce già. Per correggere un'ora, cliccaci sopra in modifica; per toglierla, premi la **×** nell'angolo.

Per un corso che dura solo alcune settimane usa **Modifica la settimana tipo in un intervallo di settimane**. Nella griglia delle settimane:

| Azione | Risultato |
| --- | --- |
| Clic | Una settimana |
| Trascina | Più settimane di seguito |
| ⌘+clic (Mac), Ctrl+clic (Windows) | Aggiungi o togli una settimana |
| ⇧+clic | Dall'ultima scelta a questa |

Poi premi **Modifica queste settimane**.

## Copiare una settimana

In modifica trovi **Copia lo stampo di questa settimana** e **Incolla lo stampo della settimana N**. Copia una settimana, spostati su un'altra e incolla.

Se la settimana di destinazione ha già ore, RT chiede «Questa settimana ha già un orario. Sostituirlo?». Si sostituiscono solo le ore **Da seguire**: quelle con un altro stato o con la lezione restano. Le ore incollate valgono solo per quella settimana, non cambiano la settimana tipo.

In vista **Anno** puoi incollare su più settimane insieme: premi **Modifica orario** › **Seleziona più settimane** e clicca le settimane.

## Un'ora della settimana

Clic su un'ora per aprirla. In alto ci sono materia, giorno, orario e docente, poi gli stati:

| Stato | Quando |
| --- | --- |
| **Da seguire** | Ora futura. RT lo mette da solo. |
| **Seguita** | C'è la lezione, oppure l'hai segnata tu. |
| **Non seguita** | Ora passata senza lezione. RT lo mette da solo. |
| **Da saltare** | Non ci andrai e non la recuperi. |
| **Annullata** | Il docente non ha fatto lezione. |

Se l'ora ha già una lezione, lo stato è **Seguita** e non si cambia. Con **Abilita pianificazione**, nelle [impostazioni](#impostazioni-del-calendario), resta **Da seguire** finché l'ora non è passata. **Note** aggiunge una nota all'ora: nella griglia la segnala un puntino sull'icona.

Sotto c'è la lezione collegata:

- con la lezione: le unità apprese (es. 3/8), **Studia**, **Apri lezione**, **Scollega lezione**;
- senza lezione: **Collega una lezione** (scegli dall'elenco) e **Importa una lezione per quest'ora**, che apre [Nuova lezione](/guida/nuova-lezione) con data e ora già scritte.

RT collega da solo una lezione a un'ora quando hanno la stessa data, la stessa materia e la stessa ora di inizio.

## Un giorno intero

Clic sul nome del giorno in cima alla colonna: **Non seguita**, **Da saltare**, **Annullata** valgono per tutte le ore del giorno. **Come da orario** toglie lo stato del giorno.

## Preparare più lezioni

Apri **Prepara lezioni** dal menu del giorno o sopra l’elenco delle ore in vista **Giorno**.

1. Aggiungi le registrazioni. Con **Parti della stessa lezione** scegli un’ora e ordina i file.
2. Con **Lezioni diverse** scegli un’ora per ogni registrazione. Se più file appartengono alla stessa ora, spunta **Parti della stessa lezione** per quell’ora.
3. Premi **Rivedi abbinamenti** e controlla ore, file ed esclusi. La lavorazione parte quando confermi con **Accoda**.

## Vista Anno

Una riga per settimana, divise per mese. Le ore hanno il colore della materia, più chiaro nelle settimane future. Grigio vuol dire annullata, bordo rosso non seguita. La settimana di oggi ha il bordo nero.

Clic per selezionare una settimana, doppio clic o Invio per aprirla.

## Lezioni mancanti

Nel **Riepilogo della settimana** premi **Inizio del periodo**: da quella settimana RT conta le ore passate senza lezione, tranne quelle **Da saltare** o **Annullate**.

Nell'[elenco delle lezioni](/guida/lezioni) compare allora un triangolo arancione, «N lezioni mancanti», nell'intestazione dei gruppi. Clic su una voce per aprire quell'ora nel calendario. L'avviso si spegne con **Avviso lezioni mancanti**, nelle impostazioni dell'elenco.

## Impostazioni del calendario

- **Giorni nel calendario**: un giorno nascosto tiene il suo orario e non conta nelle lezioni mancanti; riaccendendolo ricompare.
- **Inizia alle** e **Finisce alle**: le ore mostrate nella vista **Settimana**. Una lezione fuori da queste ore si vede comunque.
- **Docente** e **Ore annullate** si possono nascondere.
- **Abilita pianificazione**: un'ora futura con la lezione è **In programma** e diventa **Seguita** quando passa. È la stessa impostazione di [Lezioni](/guida/lezioni#in-programma).

## Salvare o spostare l'orario

In fondo alle impostazioni del calendario ci sono **Esporta l'orario** e **Importa un orario**. Il file `rt-orario-<data>.rtcal` contiene la settimana tipo, le modifiche delle singole settimane, le materie e i docenti. Non contiene stati, note né lezioni.

Importando puoi scegliere **Solo in un periodo** (**Dal**, **Al**). Se l'orario attuale ha già ore in quel periodo, il pulsante diventa **Sostituisci**.

## Se qualcosa non va

- **Un'ora resta «Non seguita» anche se hai la lezione.** Data, materia o ora di inizio della lezione non coincidono con l'ora. Apri l'ora e usa **Collega una lezione**.
- **Gli stati sono grigi e non si cliccano.** L'ora ha già una lezione: resta **Seguita**. Usa **Scollega lezione** se il collegamento è sbagliato.
- **Alcune registrazioni sono escluse.** Premi **Rivedi gli esclusi** per cambiare ora o sostituire un file. Se due parti hanno lo stesso nome, rinomina un file prima di aggiungerlo di nuovo.
- **In modifica vedi «Fuori dall'intervallo scelto».** Stai guardando una settimana che non fa parte dell'intervallo: torna a una settimana scelta o cambia l'intervallo.
- **«Il file non contiene un orario valido» o «Il file supera 1 MB».** Il file non è un `.rtcal` di RT.
