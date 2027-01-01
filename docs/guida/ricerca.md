# Ricerca

La stessa sintassi vale in **Cerca**, nella pagina [Lezioni](/guida/lezioni), e in **Cerca lezione** e **Cerca domande**, nei [filtri delle domande](/guida/ripasso#filtri). È quella del browser di Anki, con i campi di RT.

## Parole

| Scrivi | Trova |
| --- | --- |
| `rene cuore` | Tutte e due le parole, in qualunque ordine |
| `rene or cuore` | Almeno una delle due |
| `-rene` | Chi non contiene «rene» |
| `ferri (rene or cuore)` | «ferri» e almeno una delle altre due |
| `"plesso brachiale"` | Le parole di fila |
| `card*gia` | `*` vale qualsiasi testo, anche niente |
| `d_abete` | `_` vale un carattere |
| `w:rene` | La parola intera: «rene», non «renello» |
| `re:ren[ei]` | Un'espressione regolare. Con spazi o parentesi va tra virgolette: `"re:ren[ei] destr[oi]"` |

Maiuscole e accenti non contano. Per cercare proprio `*`, `_`, `"`, `:` o `(`, metti prima una barra rovesciata: `\*`.

## Campi

`campo:valore` cerca solo lì, e il valore deve corrispondere per intero: `materia:patologia` non trova «Patologia generale», `materia:pat*` sì. Un valore con spazi va tra virgolette: `docente:"de luca"`.

| Campo | Dove vale |
| --- | --- |
| `materia:` `docente:` `titolo:` | Lezioni e domande. Con più docenti separati da virgola basta uno |
| `argomenti:` | Lezioni e domande. Basta un argomento dell'elenco |
| `data:` | Lezioni e domande: `data:28/10/2026`, `data:ottobre`, `data:2026-10`, `data:>=01/10/2026` |
| `domanda:` `alternativa:` `risposta:` | Solo domande. `risposta:` guarda le risposte che hai dato |
| `tipo:` | Solo domande: `tipo:quiz`, `tipo:mirata`, `tipo:vasta` o il nome di un tipo personalizzato |
| `unità:` | Solo domande. `unità:1` comprende 1.1 e 1.2 |

`docente:` senza valore trova le lezioni senza docente; `docente:_*` quelle che ne hanno uno.

## Stati, numeri e giorni

| Scrivi | Trova |
| --- | --- |
| `is:nuova` `is:iniziata` `is:finita` | Lezioni senza unità studiate, a metà, o con ogni unità appresa o ignorata |
| `is:pronta` `is:da-verificare` `is:da-completare` `is:errore` | Lo stato della lezione, come il pallino nell'elenco |
| `is:scadenza` `is:da-porre` `is:posta` | Solo domande. Lì `is:nuova` vale come `is:da-porre` |
| `is:sbagliata` `is:corretta` | Solo domande: l'esito dell'ultima risposta |
| `prop:domande>10` | Numeri della lezione: `unità`, `apprese`, `domande`, `da-porre`, `media`, `durata` in minuti, `costo` |
| `prop:risposte>=3` | Solo domande: quante volte hai risposto |
| `rated:7` | Lezioni aperte nello Studio, o domande a cui hai risposto, negli ultimi 7 giorni. `rated:1` è oggi |

Per i numeri valgono `=`, `!=`, `<`, `>`, `<=` e `>=`. Funzionano anche `is:due`, `is:new` e `is:review` di Anki.

## Esempi

- `docente:ferri materia:pat*`: le lezioni di Ferri nelle materie che iniziano per «pat».
- `materia:fisiologia -is:finita`: cosa ti resta da studiare di Fisiologia.
- `tipo:quiz is:sbagliata rated:7`: i quiz sbagliati nell'ultima settimana, in **Cerca domande**.

## Se qualcosa non va

- **«Filtro che non esiste».** Il nome prima dei due punti non è fra quelli sopra.
- **Un campo non trova niente.** Il valore deve corrispondere per intero: aggiungi `*` prima, dopo o da tutte e due le parti, come `titolo:*diabete*`.
