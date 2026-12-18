# Come RT lavora una lezione

Cosa succede dopo **Avvia** in **Nuova lezione**, cosa arriva al fornitore di IA e cosa paghi.
L'avanzamento si segue in **Job in corso** e nel pannello **Dettagli** della lezione.

## Le fasi

| Fase | Cosa fa | Dove lavora |
| --- | --- | --- |
| **Trascrizione e setup** | Unisce gli audio nell'ordine in cui li hai messi e li trascrive. Legge slide, PDF e foto | Sul computer. Le pagine con poche parole e molte figure vanno al modello per la descrizione delle immagini |
| **Preparazione** | Divide la trascrizione in segmenti con il tempo dell'audio | Sul computer |
| **Scaletta** | Raggruppa la trascrizione in unità con un titolo | Fornitore di IA |
| **Rielaborazione** | Scrive il testo di ogni unità dalla trascrizione e dai materiali | Fornitore di IA |
| **Revisione** | Cerca errori nel testo rielaborato. Solo se è acceso in **Nuova lezione** | Fornitore di IA |
| **Arricchimento** | Propone visualizzazioni e immagini. Solo se è acceso in **Nuova lezione** | Fornitore di IA |
| **Documento** | Monta il documento finale con le immagini dei materiali | Sul computer |

Con **Solo trascrizione** acceso in **Nuova lezione**, RT si ferma dopo la trascrizione e non usa l'IA.

Le domande per il ripasso non fanno parte della lavorazione: si generano dal pannello [Domande](/guida/domande).

## Quando RT aspetta te

- **Scaletta.** Dipende da **Impostazioni › Lavorazione delle lezioni › Approvazione della scaletta**: **Procedi da sola** (predefinito), **Attendi qualche secondo** oppure **Aspetta sempre me**.
- **Revisione.** Se trova errori, la lezione si ferma su «Serve la tua decisione». Il documento finale arriva dopo che hai deciso ogni segnalazione in [Verifica con LLM](/guida/verifica).

## Se una fase si interrompe

Se una o più unità non riescono, la lezione si ferma prima delle fasi successive. Le unità completate restano salvate: **Riprova** rifà solo quelle mancanti.

## In parallelo o in fila

**Impostazioni › Lavorazione delle lezioni › Lavora in parallelo** è acceso di base.

- **Acceso:** le parti della lezione si rielaborano insieme. È più veloce; ogni unità vede solo le unità della sua parte.
- **Spento:** le unità si rielaborano una dopo l'altra e ognuna vede tutte le precedenti. È più lento.

## Cosa arriva al fornitore di IA

| Cosa fai | Cosa riceve il fornitore |
| --- | --- |
| Trascrizione con il motore di RT | Niente: l'audio resta sul computer |
| Trascrizione con un server personalizzato | L'audio |
| Scaletta e Rielaborazione | Il testo della trascrizione e dei materiali, le descrizioni delle immagini, il commento per l'IA |
| Revisione | Il testo rielaborato e i materiali; a volte l'immagine di una pagina, quando serve a confrontarla |
| Descrizione delle immagini | Le immagini di slide, PDF e foto |
| Posizione delle immagini nel testo | Il testo delle unità e le immagini delle pagine |
| Domande, Chat dello Studio, correzione delle risposte | Il testo delle unità e quello che scrivi tu |

Il modello di ogni fase si sceglie in **Impostazioni › Modelli e connessioni › Modelli per fase**. Per chi riceve cosa, vedi anche [Privacy](/guida/privacy).

## Cosa paghi

Paghi il fornitore di IA, con la tua chiave, per ogni chiamata. La trascrizione con il motore di RT è gratuita.

Il costo vero di una lezione è nel pannello **Dettagli**, alla voce **Costo**: **dettaglio** lo divide per fase. Un asterisco `*` vuol dire che alcune chiamate non hanno un prezzo noto.
Per scegliere i modelli in base al prezzo, vedi [Chiavi e costi](/guida/chiavi-e-costi).
