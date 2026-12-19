# Schermate della lezione di esempio

`scripts/make_sample_lesson.py` allega `<unità>.webp` all'unità con lo stesso numero. Se un file manca, l'unità resta senza immagine.

Poche schermate: solo ciò che dalla lezione non si vede (la lezione stessa la prova chi legge). Ognuna sotto 150 KB, tema chiaro, deviceScaleFactor 2. Il testo alternativo è in `SCREENSHOT_ALT` nello script.

| File | Unità | Cosa mostra |
| --- | --- | --- |
| `4.1.webp` | 4.1 La prima lezione vera | **Nuova lezione** con un audio, una slide, materia, docente, data e ora (senza avvisi di configurazione) |

Come rifarle: server e2e locale (`scripts/e2e_server.py`) e Playwright con Chromium avviato con `--lang=it-IT` e `LANG=it_IT.UTF-8`, altrimenti data e ora escono in formato americano.
