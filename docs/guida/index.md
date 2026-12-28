# Primi passi

RT trasforma la registrazione di una lezione in un testo diviso in unità, lo confronta con slide e PDF del docente e prepara le domande per il ripasso. Lezioni, note e chiavi restano sul tuo computer.

Se RT non è ancora installato, parti da [Installazione](/guida/installazione).

## Configurazione guidata

Compare al primo avvio. Finché non c'è una connessione, ogni pagina di RT ti riporta qui. **Configura dopo** la chiude: la riapri da **Completa la configurazione** (nell'avviso giallo) o da **Impostazioni › Info e aggiornamenti › Configurazione guidata**.

Tre passi, che puoi riaprire cliccando sul loro nome in alto.

1. **Connessione.** Scegli il **Servizio** e incolla la **Chiave API**. Il **?** accanto al campo spiega come ottenere la chiave da quel servizio. Quale scegliere e quanto costa: [Chiavi e costi](/guida/chiavi-e-costi).
2. **Modello.** Ne basta uno: con **Usa questo modello per tutte le fasi** RT lo usa ovunque. Quello con l'etichetta **Consigliato** è un buon punto di partenza. I modelli sotto **Facoltativi** (descrizione delle immagini, generazione di immagini, modello decisionale) puoi lasciarli vuoti: RT te li chiede quando servono. **Personalizza per fase** sceglie un modello diverso per ogni fase.
3. **Pronto.** Il riepilogo dice cosa è a posto (✓) e cosa manca (–). Da qui provi la lezione d'esempio o crei la prima lezione.

Sotto i passi c'è sempre il riquadro **Trascrizione**: RT scarica da solo il proprio motore di trascrizione, che lavora sul computer. **Usa un server personalizzato** serve solo se trascrivi con un servizio esterno.

## Lezione d'esempio

**Prova la lezione di esempio** (nel passo **Pronto** o nella schermata di benvenuto) apre **Introduzione a RT**: una lezione già elaborata, con 8 unità e 5 domande. Non costa niente e funziona anche senza chiave.

La lezione d'esempio non compare nella ricerca, nell'elenco delle materie e nel calendario. Quando non ti serve più, eliminala come ogni altra lezione. Per riaverla: **Impostazioni › Info e aggiornamenti › Lezione di esempio**.

## Prima lezione vera

1. Premi **+** in alto a sinistra (**Nuova lezione**).
2. Aggiungi l'audio e, se li hai, slide, PDF o foto della lavagna. Tutti i campi sono spiegati in [Nuova lezione](/guida/nuova-lezione).
3. Premi **Avvia**.

RT trascrive l'audio sul computer, poi manda il testo al servizio di IA che hai scelto. Nell'elenco delle lezioni la lezione resta **In corso** finché lavora. Il dettaglio delle fasi è in **Lavorazioni**, l'icona in basso a sinistra.

Quando è **Pronta** o **Da verificare**:

1. Leggi e correggi il testo: [La pagina della lezione](/guida/lezione).
2. Controlla le segnalazioni dell'IA: [Verifica](/guida/verifica).
3. Studia: [Studio](/guida/studio). Lo Studio di una lezione nuova parte dalla [Bussola](/guida/bussola), dove prevedi le unità e fissi la prima sessione.
4. Ripassa con le domande: [Ripasso](/guida/ripasso).

## Se qualcosa non va

- **Ogni pagina riporta alla configurazione guidata.** Manca ancora una connessione. Completa il passo **Connessione** oppure premi **Configura dopo**.
- **«Mancano ancora la chiave e i modelli».** Senza connessione e modello RT non elabora lezioni nuove. La lezione d'esempio funziona lo stesso.
- **«Trascrizione audio non disponibile su questo computer».** Il motore di RT non funziona su questo computer. Usa un server personalizzato nel riquadro **Trascrizione**, oppure crea lezioni solo da appunti e PDF.
- **Il riepilogo dice «Errore nel download» accanto a Trascrizione.** Premi **Riprova** in **Impostazioni › Lavorazione delle lezioni**, riquadro **Componenti di RT**.
