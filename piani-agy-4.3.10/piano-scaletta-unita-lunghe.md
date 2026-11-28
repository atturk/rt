# Piano agy (4.3.10b9): spezzare le unità troppo lunghe della scaletta

Branch `agy/4.3.10-scaletta`. Solo codice + test automatici (RT_DATA_DIR/HOME/USERPROFILE finti, keyring null,
mai ~/.rt, Application Support/RT o Portachiavi veri). Le verifiche reali le fa Claude.

## Problema (test di qualità sul Pro, 28/11)
La scaletta non è deterministica: su PGSS (343 segmenti) una volta ha dato 16 unità e un'unità (5.6) copriva da sola
64 segmenti (≈ il doppio delle altre). La rielaborazione di un'unità produce comunque ~3,5k token in uscita, quindi
un'unità enorme viene riassunta e perde gli esempi svolti (k=1..3, paziente con 4 sedute). Con la stessa scaletta a
19 unità la modalità «macro» (parallela, predefinita) conserva gli esempi: il difetto è la scaletta, non il contesto.

## 1. Divisione deterministica dopo la scaletta (rt/pipeline/outline.py)
- Dopo che la scaletta del modello è stata validata (e prima di salvarla / mostrarla per l'approvazione), ogni unità
  che supera `MAX_UNIT_WORDS` parole di trascrizione (costante, 1800; misura con le parole dei segmenti tra
  start_segment_id ed end_segment_id) va divisa in N parti consecutive, N = ceil(parole / 1800), con confini sui
  segmenti: scegli il confine più vicino al punto ideale preferendo la pausa più lunga tra segmenti consecutivi
  (start del successivo − end del precedente) entro ±15% delle parole.
- Titoli: «<titolo> (1/2)», «<titolo> (2/2)». Id rinumerati nella macro (5.6 → 5.6, 5.7; le successive scalano) in
  modo coerente con tutto ciò che usa gli id di unità (approvazione scaletta, outline_extension, materiali/immagini
  collegati alle unità, edits). Se la scaletta arriva da una revisione con feedback o da un'estensione, vale lo stesso.
- Una scaletta già approvata/salvata da lezioni esistenti NON si tocca (solo scalette nuove o rigenerate).
- Log informativo: «Scaletta: unità 5.6 divisa in 2 (3400 parole)».

## 2. Prompt della scaletta
- Nel prompt della scaletta aggiungi l'indicazione che ogni unità copra al massimo circa 1500 parole di trascrizione
  e che esercitazioni/esempi svolti distinti vadano in unità separate. La divisione del punto 1 resta come rete.

## 3. Test
- Unità di 64 segmenti / 3400 parole → 2 unità, confine su pausa lunga, id e titoli rinumerati, unità successive
  scalate; unità sotto soglia invariate; scaletta esistente approvata invariata; idempotenza (rieseguire non ridivide).
