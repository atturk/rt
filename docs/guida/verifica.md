# Verifica

Un modello rilegge il testo rielaborato di ogni unità, lo confronta con il trascritto e con le fonti e propone correzioni: le segnalazioni. Si apre dall'icona a scudo nella barra della lezione.

Il modello si sceglie in **Impostazioni › Modelli e connessioni**, alla fase **Verifica**.

## Quando parte

- Da sola, dopo la rielaborazione, se in **Nuova lezione** era acceso **Verifica**.
- Con il pulsante **Verifica** del pannello, quando vuoi tu.
- Su un pezzo di testo: selezionalo, tasto destro › **Verifica questa parte**. In basso compare «N segnalazioni trovate» con **Apri Verifica**.

La verifica richiede la rielaborazione finita. Ogni unità verificata è una chiamata al modello e ha un costo.

## Riga di stato

In alto leggi quante segnalazioni restano da decidere e quante unità sono verificate, per esempio «3 da decidere · 6/8 unità verificate». Sotto, «Documento in aggiornamento» vuol dire che RT sta ricostruendo il documento con le tue decisioni. Mentre la verifica gira compare **Interrompi**.

## Pulsanti in alto

| Pulsante | Cosa fa |
| --- | --- |
| :icona-shield-check: **Verifica** | Verifica solo le unità mai verificate, cambiate o fallite. Il numero dice quante sono. |
| :icona-clock: :icona-triangle-alert: **Ordine delle segnalazioni** | Alterna **Cronologico** e **Gravità**. La scelta resta. |
| :icona-eye: **Mostra decise** | Mostra anche le segnalazioni già decise, per cambiare idea. |
| :icona-check-check: **Accetta tutte le correzioni da decidere** | Accetta in un colpo le correzioni pronte. Chiede conferma. |
| :icona-undo-2: **Annulla l'ultima decisione** | Annulla l'ultima scelta; dopo Accetta tutte le annulla tutte. |
| :icona-ellipsis: **Azioni della verifica** | **Riesegui tutta la lezione** (dopo una verifica completa) e **Esegui senza classificatore**. |

**Accetta tutte** lascia da decidere a mano gli avvisi di paragrafo, i testi cambiati e i soli suggerimenti.

Apri **Confronta testo e fonte** per vedere il passaggio accanto alla pagina citata. Usa le frecce della finestra per cambiare segnalazione. Sul telefono, alterna **Mostra la fonte** e **Torna al testo** per riprendere dallo stesso punto. Premi **Chiudi** per decidere sulla segnalazione che stavi confrontando.

## Elenco delle unità

Ogni unità mostra il suo stato: **Senza problemi**, **Con segnalazioni**, **Testo cambiato**, **Mai verificata**, **Verifica fallita**, **Esclusa dal classificatore**. I puntini a destra sono le segnalazioni da decidere: rosso gravità alta, giallo media, grigio bassa.

- Clic sul titolo: il testo scorre a quell'unità.
- Freccia a sinistra: apre o chiude le sue segnalazioni.
- Al passaggio del mouse: **Verifica l'unità** e il menu **⋯** con **Riesegui l'unità** ed **Esegui senza classificatore**.

**Testo cambiato** compare quando hai modificato il testo dell'unità dopo la verifica: **Verifica** la riprende.

**Esclusa dal classificatore** vuol dire che il Classificatore l'ha giudicata non didattica (informazioni organizzative o nessun contenuto): la verifica la salta. Succede solo se il Classificatore **Rilevanza** è **Nella lavorazione**. Se non sei d'accordo, il menu **⋯** dell'unità › **Esegui senza classificatore** la verifica lo stesso, oppure correggi l'etichetta da **Apri il Classificatore** (vedi [Classificatore](/guida/arricchimento#classificatore)).

**Esegui senza classificatore** riverifica senza il prefiltro, che salta le unità giudicate già corrette. Dal menu **⋯** in alto restano fuori le unità escluse; dal menu di un'unità esclusa si verifica proprio quella. Costa di più: ogni unità passa dal modello.

## Una segnalazione

In testa trovi il tipo e la gravità.

| Tipo | Cosa segnala |
| --- | --- |
| **Errore concettuale** | Un'affermazione scientificamente sbagliata o contraddittoria, che sia un lapsus del docente o un errore della rielaborazione. |
| **Fedeltà al parlato** | Il testo dice cose che nel trascritto non ci sono. Compare solo se in Impostazioni il Classificatore **Deriva dal trascritto** è **Nella lavorazione**. |
| **Qualità ASR · statistica** | In quel punto la trascrizione dell'audio è poco sicura. |
| **Qualità ASR · modello** | Il modello ha ricontrollato un punto poco sicuro e sospetta un errore. |

L'etichetta **Possibile errore del docente** indica che l'errore sembra del docente, non della rielaborazione. Non c'è una correzione da accettare: puoi solo mantenere il testo.

Sotto il tipo ci sono la **Correzione proposta**, il motivo e, quando c'è, la frase del docente dalle fonti («Docente: …»). Con il pannello aperto la segnalazione è evidenziata anche nel testo; un clic nel testo la apre.

Le scelte:

- **Accetta la correzione** (✓): il testo dell'unità cambia.
- **Mantieni il testo attuale** (✗): il testo resta com'è e la segnalazione si chiude.
- **Ascolta da mm:ss** (cuffie): riascolti il punto, se la lezione ha l'audio.

Per scrivere una correzione tua fai doppio clic sulla **Correzione proposta**, modifica e premi ⌘+Invio (Ctrl+Invio su Windows). Esc annulla. La segnalazione risulta **modificata**.

Gli avvisi di paragrafo (**Fedeltà al parlato** e **Qualità ASR**) non hanno una correzione: controlla il passaggio e premi **Ho controllato**.

Dopo ogni scelta, in basso compare per 5 secondi un avviso con **Annulla**. Quando hai deciso tutto, il pannello mostra «La verifica è tutta decisa» con il conto di accettate, modificate e mantenute.

## Perché conviene decidere tutto

Finché un'unità ha segnalazioni da decidere, le sue domande non vengono poste nel Ripasso. Nel pannello [Domande](/guida/domande) quelle domande hanno un puntino arancione.

## Se qualcosa non va

- **Verifica è spento.** Passa il mouse sul pulsante: dice il motivo. Di solito la rielaborazione non è finita, oppure tutte le unità sono già verificate.
- **«Posizione nel testo non trovata».** Il modello ha citato una frase che nel testo non c'è. Puoi solo rifiutare la segnalazione.
- **«Pagina della fonte non individuata».** Usa la citazione mostrata nel confronto per cercare il materiale nell'Archivio.
- **«Testo cambiato» su una segnalazione.** Hai modificato quel passaggio dopo la verifica. Premi **Chiudi**, oppure **Verifica di nuovo l'unità**.
- **«Da riconfermare».** Il testo è cambiato dopo la tua decisione. Riconferma la correzione oppure mantieni il testo attuale.
- **«Verifica fallita» su un'unità.** La chiamata al modello non è riuscita. Premi **Verifica l'unità**; se fallisce ancora, controlla la chiave in **Impostazioni › Modelli e connessioni**.
