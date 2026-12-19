# Contribuire a RT

Grazie per l'interesse. RT è sviluppato da una persona: le proposte piccole e mirate hanno più probabilità di entrare.

## Segnalare un bug o proporre un'idea

- **Dall'app**: **Impostazioni › Bug e feedback**. Il modulo arriva con versione e sistema già compilati e puoi allegare i registri con i dati personali tolti.
- **Su GitHub**: apri una [issue](https://github.com/atturk/rt/issues/new/choose). Scrivi versione di RT, sistema operativo, cosa hai fatto e cosa ti aspettavi.
- **Vulnerabilità**: non aprire una issue pubblica, segui [SECURITY.md](SECURITY.md).

## Proporre codice

1. Apri prima una issue se la modifica cambia l'interfaccia o il comportamento: si decide insieme se e come farla.
2. Parti dal branch beta in corso (`claude/rt-<versione>-beta`, il più recente) e apri la pull request verso quel branch, non verso `main`.
3. Aggiungi le tue righe nella sezione della versione in corso di [`CHANGELOG.md`](CHANGELOG.md), sotto Novità, Modifiche o Correzioni. Il testo finisce nelle note di rilascio e nell'app: scrivilo per chi usa RT.
4. Fai girare i test della parte che tocchi (comandi nel [README](README.md#sviluppo)). La CI li rifà su macOS e Windows.
5. Testi dell'interfaccia e della guida in italiano, con le regole di [`docs/guida/STILE.md`](docs/guida/STILE.md).

Non mettere nel repository dati personali, registrazioni vere, chiavi o percorsi del tuo computer: usa dati di prova.

Inviando una pull request accetti che il tuo contributo sia distribuito con la licenza del progetto, [AGPL-3.0](LICENSE).
