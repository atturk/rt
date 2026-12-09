# Ripasso e autovalutazione

La scheda **Ripasso** ti permette di consolidare la memoria a lungo termine attraverso domande mirate su ciascuna unità.

## Domande di verifica

Per ogni unità elaborata puoi generare una batteria di domande di autovalutazione:
- Le domande coprono sia i concetti teorici fondamentali sia i dettagli operativi emersi durante la spiegazione.
- Se l'unità ha ancora segnalazioni di incongruenza aperte nella scheda Verifica, RT ti chiederà di risolverle prima di rendere visibili le domande definitive, per evitare di memorizzare informazioni errate.

## Sessioni di ripasso

Durante la sessione:
1. Leggi la domanda e scrivi la risposta, oppure dettala a voce.
2. RT la valuta con il modello e ti mostra un commento con i punteggi di correttezza, completezza e attinenza.
3. Se la risposta è incompleta arriva una domanda di approfondimento; con «Non lo so» vedi cosa mancava.

## Il pannello Domande

Dalla scheda della lezione puoi gestire l'intero pool di domande nel pannello **Domande**:

- **Pannello allargabile**: trascina il bordo sinistro del pannello per allargarlo (la larghezza viene ricordata). Oltre i 700 px il pannello passa alla vista allargata con i filtri nella colonna sinistra, i chip dei filtri attivi in alto e l'elenco a tabella.
- **Riepilogo e generazione**: in cima vedi quante domande restano da porre e la barra proporzionale per tipo. Sotto «Genera altre domande» puoi generare su tutta la lezione oppure scegliere le unità dalla striscia (clic singolo per attivare o disattivare, trascinamento per un tratto, `Maiusc` + clic per un intervallo) o dal pulsante con il conteggio che apre l'elenco per sezioni. Per i tipi personalizzati le unità scelte arrivano insieme al modello, così può creare domande che le collegano.
- **Filtri**: puoi filtrare per stato (*Tutte*, *Da porre*, *Poste*), per esito (*Solo corrette* ✓ o *Solo sbagliate* ✕) e per unità (e per tipo nella vista allargata). I filtri restano attivi finché il pannello è aperto.
- **Quando una domanda è «sbagliata»**: un quiz è sbagliato se l'ultima risposta è errata o «Non lo so». Per le domande aperte si guardano i punteggi dell'ultima valutazione (quelli dell'approfondimento se presente, altrimenti quelli della prima risposta): la domanda è sbagliata se hai risposto «Non lo so» oppure se almeno un punteggio tra *correttezza*, *completezza* e *attinenza* (per i tipi personalizzati solo correttezza e completezza) è sotto la soglia. Puoi cambiare la soglia (predefinita 85%) in **Impostazioni › Domande** alla voce *Soglia risposta corretta*.

> [!TIP]
> Premi l'icona di selezione nell'intestazione dell'elenco per scegliere al volo tutte le domande, quelle filtrate, le sbagliate o quelle da porre; puoi anche usare la casella di una singola unità, `Maiusc` + clic per un intervallo e `Esc` per uscire dalla selezione. Dalla barra azioni puoi segnare le domande da porre o come poste, ripassare solo quelle selezionate («Ripassa solo queste») oppure eliminarle insieme dopo conferma.

## Tipi personalizzati

In **Impostazioni › Domande** puoi creare nuovi tipi per materia o partire dai modelli pronti in galleria. Nel campo **Chiedi** basta descrivere che cosa proporre allo studente: alla chiamata al modello RT aggiunge in automatico la parte tecnica fissa (non modificabile):
- Le **regole fisse** di RT: usare solo ciò che la lezione insegna, formulare una traccia autonoma senza suggerire metodo, legge, formula o causa da dedurre, creare un elemento per ogni esempio o quadro distinto e marcare `esplicito` rispetto ai dati del docente.
- Se **Anche contenuti adatti** è spento, la regola stretta che richiede un esempio svolto con dati sufficienti (altrimenti nessun elemento).
- La regola per la **Correzione**: soluzione attesa passo per passo se è impostata su *Soluzione attesa*, oppure nessuna soluzione se si corregge con il *Testo della lezione*.
- Il formato JSON atteso, il vincolo che la risposta dello studente è sempre testuale e la regola di scrittura LaTeX.

Altre opzioni per ciascun tipo:
- **Unità consecutive**: quando generi su unità scelte manualmente, include le unità vicine precedente e successiva come contesto (usato solo se l'unità scelta non basta da sola).
- **Varianti**: scegli **No** (nessuna variante), **Dopo la risposta** (dopo la tua risposta in sessione, appena quel modello non ha altre domande aperte, RT prepara in background il numero scelto di varianti verificate da 1 a 3) oppure **Subito** (genera subito il numero scelto di varianti insieme all'originale).
