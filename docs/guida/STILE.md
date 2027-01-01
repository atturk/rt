# Come si scrive la Guida di RT

Regole per chi scrive o aggiorna `docs/guida/`. Questo file non compare nella guida (non è in `indice.yml`).
Per il formato tecnico (riquadri, immagini, link) vedi `COME-MODIFICARE.md`.

## La regola

Scrivi solo ciò che RT fa davvero, con le parole esatte dei pulsanti. Prima di tenere una frase chiediti:
se la tolgo, lo studente sbaglia qualcosa o resta bloccato? Se no, toglila.

## Contenuto

1. **Solo ciò che è vero oggi.** Ogni affermazione si controlla sul codice o nell'app prima di scriverla.
   Una funzione che non c'è (o non ancora) non si nomina.
2. **Una pagina per schermata.** Gli elementi si descrivono nell'ordine in cui compaiono: dall'alto in basso,
   da sinistra a destra. Se una schermata o un pannello non ha la sua pagina, la guida è incompleta.
3. **Solo ciò che non è ovvio.** Se il pulsante si chiama Avvia, non serve scrivere «premi Avvia per avviare».
   La guida spiega il perché, le conseguenze e ciò che non si vede (dove finisce un file, cosa costa, cosa si perde).
4. **Gli errori sono contenuto.** Ogni pagina chiude con i problemi veri di quella schermata e come uscirne.
5. **Riferimento in tabella.** Tasti, formati di file e percorsi vanno in tabelle asciutte, non in prosa.
6. **Niente terminale nelle pagine per lo studente.** I comandi `rt ...` vanno solo in `problemi.md`, in fondo,
   sotto «Per utenti esperti», e solo se nell'app non c'è un'alternativa.

## Scrittura

7. **Imperativo e «tu».** «Trascina l'audio», non «L'utente può trascinare». Non iniziare ogni frase con «Puoi».
8. **Nomi esatti, in grassetto, come nell'app.** **Impostazioni › Avanzate**, **Esporta PDF**. Un concetto, un nome:
   non alternare «scheda», «pannello», «schermata» per la stessa cosa. Percorsi con `›`.
9. **Frasi sotto le 25 parole, paragrafi di 1-3 frasi.**
10. **Numeri invece di aggettivi**, ma solo numeri controllati («ultime 12 ore», «ultimi 5 backup»).
11. **Un riquadro `[!NOTE]`/`[!WARNING]` solo per un rischio vero** (perdere dati, spendere soldi). Mai per ripetere il testo.
12. **Poche immagini.** Una schermata solo dove un'azione non si spiega a parole: ogni cambio di interfaccia le invecchia.

## Forma di ogni pagina di schermata

```markdown
# Nome della schermata

Una riga: a cosa serve e come ci arrivi.

## <Elemento o zona, nell'ordine dell'app>
Solo ciò che non è ovvio.

## <Compito comune, con un titolo d'azione>
1. Passi numerati, solo quelli non ovvi.

## Se qualcosa non va
- **Sintomo.** Causa e uscita.
```

Niente introduzione, niente riepilogo finale, niente FAQ inventate.

## Parole e frasi vietate

semplicemente, facilmente, in tutta sicurezza, garantisce, ideale, potente, completo, intuitivo, dedicato,
fondamentale, assoluta, consente di, permette di, è lo strumento che, ti aiuta a, in modo (+ aggettivo),
«a differenza di…», disclaimer di rito (consenso, responsabilità), promesse sulla qualità dell'IA
(«privo di errori», «senza allucinazioni»).

## Pagine

| File | Schermata o argomento |
| --- | --- |
| `index.md` | Primi passi: configurazione guidata, lezione d'esempio, prima lezione |
| `installazione.md` | Installare e aggiornare su Mac e Windows (link dal sito: non rinominare) |
| `lezioni.md` | Elenco delle lezioni, ricerca, filtri, selezione, importare .rt e .zip |
| `ricerca.md` | Sintassi dei campi di ricerca di lezioni e domande |
| `nuova-lezione.md` | Finestra Nuova lezione |
| `lezione.md` | Pagina della lezione: scaletta, testo ed editor, audio, menu del documento, barre in alto |
| `dettagli.md` | Pannello Dettagli e fonti |
| `verifica.md` | Pannello Verifica con LLM |
| `domande.md` | Pannello Domande |
| `arricchimento.md` | Pannelli Arricchimento e Classificatore |
| `studio.md` | Studio (link dall'app: non rinominare) |
| `lavagna.md` | Lavagna della lezione e pagina per gli altri dispositivi (link dall'app: non rinominare) |
| `bussola.md` | Bussola dello Studio: pretesting e sessioni (link dal tooltip della bussola: non rinominare) |
| `ripasso.md` | Pagina Domande: filtri, selezione, ripasso, risposte |
| `calendario.md` | Calendario e orario |
| `archivio.md` | Archivio dei materiali |
| `lavorazioni.md` | Pagina dei job |
| `impostazioni.md` | Una sezione per voce della barra laterale delle Impostazioni |
| `altri-dispositivi.md` | Telefono, rete locale, agenti e API |
| `dati-e-backup.md` | Cartella dati, .rt/.rtdb/.rtcal, backup, ripristino |
| `come-funziona.md` | Le fasi di una lavorazione, cosa va al fornitore, costi |
| `chiavi-e-costi.md` | Chiavi dei fornitori e costi reali |
| `scorciatoie.md` | Tabella dei tasti |
| `problemi.md` | Problemi e segnalazioni |
| `privacy.md` | Privacy |
