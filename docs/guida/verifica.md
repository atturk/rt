# Verifica con LLM

Un modello rilegge il testo rielaborato di ogni unità, lo confronta con il trascritto e con le fonti e propone correzioni: le issue. Si apre dall'icona a scudo nella barra della lezione.

Nel resto dell'app lo stesso passaggio si chiama **Revisione**: l'interruttore in **Nuova lezione**, la fase nell'avanzamento e nei costi. Il modello si sceglie in **Impostazioni › Modelli e connessioni**, alla fase **Review**.

## Quando parte

- Da sola, dopo la rielaborazione, se in **Nuova lezione** era acceso **Revisione**.
- Con il pulsante **Verifica** del pannello, quando vuoi tu.
- Su un pezzo di testo: selezionalo, tasto destro › **Verifica questa parte**. In basso compare «N issue trovate» con **Apri Verifica**.

La verifica richiede la rielaborazione finita. Ogni unità verificata è una chiamata al modello e ha un costo.

## Riga di stato

In alto leggi quante issue restano da decidere e quante unità sono verificate, per esempio «3 da decidere · 6/8 unità verificate». Sotto, «Documento in aggiornamento» vuol dire che RT sta ricostruendo il documento con le tue decisioni. Mentre la verifica gira compare **Interrompi**.

## Pulsanti in alto

| Pulsante | Cosa fa |
| --- | --- |
| **Verifica** (scudo pieno) | Verifica solo le unità mai verificate, cambiate o fallite. Il numero dice quante sono. |
| **Ordine delle issue** | Alterna **Cronologico** e **Gravità**. La scelta resta. |
| **Mostra decise** | Mostra anche le issue già decise, per cambiare idea. |
| **Accetta tutte le correzioni da decidere** | Accetta in un colpo le correzioni pronte. Chiede conferma. |
| **Annulla l'ultima decisione** | Annulla l'ultima scelta; dopo Accetta tutte le annulla tutte. |
| **⋯** | **Riesegui tutta la lezione** (dopo una verifica completa) e **Esegui senza classificatore**. |

**Accetta tutte** lascia da decidere a mano gli avvisi di paragrafo, i testi cambiati e i soli suggerimenti.

## Elenco delle unità

Ogni unità mostra il suo stato: **Senza problemi**, **Con issue**, **Testo cambiato**, **Mai verificata**, **Verifica fallita**, **Esclusa dal classificatore**. I puntini a destra sono le issue da decidere: rosso gravità alta, giallo media, grigio bassa.

- Clic sul titolo: il testo scorre a quell'unità.
- Freccia a sinistra: apre o chiude le sue issue.
- Al passaggio del mouse: **Verifica l'unità** e il menu **⋯** con **Riesegui l'unità** ed **Esegui senza classificatore**.

**Testo cambiato** compare quando hai modificato il testo dell'unità dopo la verifica: **Verifica** la riprende.

**Esclusa dal classificatore** vuol dire che il Classificatore l'ha giudicata non didattica (informazioni organizzative o nessun contenuto): la verifica la salta. Succede solo se il Classificatore **Rilevanza** è **In pipeline**. Se non sei d'accordo, il menu **⋯** dell'unità › **Esegui senza classificatore** la verifica lo stesso, oppure correggi l'etichetta da **Apri il Classificatore** (vedi [Classificatore](/guida/arricchimento#classificatore)).

**Esegui senza classificatore** riverifica senza il prefiltro, che salta le unità giudicate già corrette. Dal menu **⋯** in alto restano fuori le unità escluse; dal menu di un'unità esclusa si verifica proprio quella. Costa di più: ogni unità passa dal modello.

## Una issue

In testa trovi il tipo e la gravità.

| Tipo | Cosa segnala |
| --- | --- |
| **Errore concettuale** | Un'affermazione scientificamente sbagliata o contraddittoria, che sia un lapsus del docente o un errore della rielaborazione. |
| **Fedeltà al parlato** | Il testo dice cose che nel trascritto non ci sono. Compare solo se in Impostazioni il Classificatore **Deriva dal trascritto** è **In pipeline**. |
| **Qualità ASR · statistica** | In quel punto la trascrizione dell'audio è poco sicura. |
| **Qualità ASR · modello** | Il modello ha ricontrollato un punto poco sicuro e sospetta un errore. |

L'etichetta **Possibile errore del docente** indica che l'errore sembra del docente, non della rielaborazione. Non c'è una correzione da accettare: puoi solo mantenere il testo.

Sotto il tipo ci sono la **Correzione proposta**, il motivo e, quando c'è, la frase del docente dalle fonti («Docente: …»). Con il pannello aperto la issue è evidenziata anche nel testo; un clic nel testo apre la issue.

Le scelte:

- **Accetta la correzione** (✓): il testo dell'unità cambia.
- **Mantieni il testo attuale** (✗): il testo resta com'è e la issue si chiude.
- **Ascolta da mm:ss** (cuffie): riascolti il punto, se la lezione ha l'audio.

Per scrivere una correzione tua fai doppio clic sulla **Correzione proposta**, modifica e premi ⌘+Invio (Ctrl+Invio su Windows). Esc annulla. La issue risulta **modificata**.

Gli avvisi di paragrafo (**Fedeltà al parlato** e **Qualità ASR**) non hanno una correzione: controlla il passaggio e premi **Ho controllato**.

Dopo ogni scelta, in basso compare per 5 secondi un avviso con **Annulla**. Quando hai deciso tutto, il pannello mostra «La verifica è tutta decisa» con il conto di accettate, modificate e mantenute.

## Perché conviene decidere tutto

Finché un'unità ha issue da decidere, le sue domande non vengono poste nel Ripasso. Nel pannello [Domande](/guida/domande) quelle domande hanno un puntino arancione.

## Se qualcosa non va

- **Verifica è spento.** Passa il mouse sul pulsante: dice il motivo. Di solito la rielaborazione non è finita, oppure tutte le unità sono già verificate.
- **«Posizione nel testo non trovata».** Il modello ha citato una frase che nel testo non c'è. Puoi solo rifiutare la issue.
- **«Testo cambiato» su una issue.** Hai modificato quel passaggio dopo la verifica. Premi **Chiudi**, oppure **Verifica di nuovo l'unità**.
- **«Da riconfermare».** Il testo è cambiato dopo la tua decisione. Riconferma la correzione oppure mantieni il testo attuale.
- **«Verifica fallita» su un'unità.** La chiamata al modello non è riuscita. Premi **Verifica l'unità**; se fallisce ancora, controlla la chiave in **Impostazioni › Modelli e connessioni**.
