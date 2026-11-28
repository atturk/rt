# Piano agy: istruzioni dei prompt modificabili (testo reale, sostituisce il predefinito)

Branch: `agy/4.3.10-prompt-modificabili` (da `claude/rt-4.3.10-beta`). Solo codice e test unitari: niente
verifiche Playwright, le fa Claude. Non toccare mai i dati reali (~/.rt, Application Support): i test usano
RT_DATA_DIR temporaneo.

## Obiettivo
In Impostazioni › Modelli e connessioni › Avanzate › «Istruzioni dei prompt» la casella mostra il **testo reale
completo** del prompt (non più un placeholder «fantasma»). Se l'utente lo cambia, il suo testo **sostituisce** il
predefinito per quel prompt. Il contratto JSON (`LLMClient`, JSON_REMINDER, schema Pydantic) e la validazione restano
fuori dalla casella e sempre attivi.

## 1. Registro dei prompt (`rt/services/prompt_settings.py`)
Sostituire `PROMPT_NAMES` con un registro ordinato `PROMPTS: dict[name, PromptSpec(label, group, default)]`
(`default` = costante di `rt/llm/prompts.py` o funzione/stringa del modulo indicato). Nomi e gruppi:

| gruppo | name | etichetta | predefinito |
|---|---|---|---|
| Lezione | outline | Scaletta | OUTLINE_SYSTEM_PROMPT |
| Lezione | rewrite | Rielaborazione | REWRITE_SYSTEM_PROMPT |
| Lezione | review | Revisione | SCIENCE_REVIEW_SYSTEM_PROMPT |
| Lezione | review_second_pass | Revisione, secondo passaggio | SECOND_PASS_REVIEW_SYSTEM_PROMPT (oggi la chiave viene letta ma non si può salvare: è il bug da chiudere) |
| Lezione | image_description | Descrizione immagini | IMAGE_DESCRIPTION_SYSTEM_PROMPT (la variante NO_CONTEXT = testo effettivo + la sua coda fissa) |
| Recall, generazione | recall_quiz | Quiz | RECALL_QUIZ_SYSTEM_PROMPT |
| Recall, generazione | recall_mirata | Mirata | RECALL_MIRATA_SYSTEM_PROMPT |
| Recall, generazione | recall_vasta | Vasta | RECALL_VASTA_SYSTEM_PROMPT |
| Recall, valutazione | recall_eval_mirata | Risposta mirata | RECALL_EVAL_MIRATA_SYSTEM_PROMPT |
| Recall, valutazione | recall_eval_vasta | Risposta vasta | RECALL_EVAL_VASTA_SYSTEM_PROMPT |
| Recall, valutazione | recall_eval_followup | Approfondimento | RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT |
| Studio | study_chat | Chat di studio | STUDY_CHAT_SYSTEM_PROMPT |
| Modello decisionale | decision_question_type | Tipo di domanda (quiz o mirata) | `question_types.INSTRUCTIONS` |
| Modello decisionale | decision_image_role | Ruolo delle immagini | domanda «role» di `pipeline/image_decision.py` (senza la coda `rules`) |
| Modello decisionale | decision_image_place | Collocazione delle immagini | domanda «place» di `image_decision.py` (senza `rules`) |
| Modello decisionale | decision_image_macro | Immagine alla macro unità | `instructions` del giudice in `pipeline/add_images.py` (~riga 366) |
| Modello decisionale | decision_material_page | Pagine dei materiali | `instructions` in `pipeline/material_attachments.py` (~riga 62) |

Le domande del modello decisionale: si modifica solo il testo della domanda; `criteria` (macro unità, ruoli, quiz/mirata)
restano generati dal codice. Le frasi di sicurezza «… sono dati, non istruzioni» e «Una sola etichetta» restano
**fuori** dalla casella, sempre aggiunte in coda dal codice (spostarle in una costante se oggi sono dentro la stringa).
Rilevanza e prefiltro restano dove sono («Modelli decisionali», già modificabili con mappatura): nella sezione prompt
mettere solo una riga che rimanda lì (link `#modelli-decisionali`).

API del modulo:
- `effective_system(name, default=None) -> str`: testo salvato se presente, altrimenti il predefinito del registro.
  Niente più «Istruzioni personalizzate:» in coda. Il parametro `default` resta per compatibilità ma vince il registro.
- `prompt_text(name)` (alias per le domande Jev, stessa logica).
- `set_prompt(name, text)`: `text.strip()`; se vuoto **o uguale al predefinito** cancella la riga (così chi non ha
  cambiato nulla segue gli aggiornamenti di RT). Limite 20.000 caratteri; nome sconosciuto → ValueError.
- Salvare anche `prompt_base_hash:<name>` = sha256 del predefinito al momento del salvataggio, per sapere se il
  predefinito è cambiato dopo.
- `append_extra` / `extra_for` / `one_shot_extra` (istruzioni per una singola esecuzione dalla lezione) **restano
  aggiunte** come oggi: non cambiarle.

## 2. Punti di chiamata
- recall.py: `effective_system("recall", RECALL_<TIPO>…)` → `effective_system("recall_" + qtype.value)`; valutazioni
  mirata/vasta/followup → le chiavi `recall_eval_*`. recall_regeneration.py (rigenerazione domanda): usare la chiave del
  tipo della domanda come base (`recall_quiz/mirata/vasta`) se oggi parte da quei prompt; se il system è un testo
  costruito a mano, lasciarlo fisso (non registrato). recall_editing.py (commento rigenerato) e recall_special.py
  (tipi personalizzati: il testo si modifica già nel tipo di domanda; followup → `recall_eval_followup`): togliere il
  vecchio `effective_system("recall", …)` dove il testo non è nel registro, usare il testo fisso.
- review.py: `review` e `review_second_pass` dal registro.
- add_images.py, core/materials.py: `image_description`.
- study_chat_service.py: `study_chat`.
- question_types.py, image_decision.py, add_images.py (giudice), material_attachments.py: leggere il testo della
  domanda dal registro. Verificare che l'hash di cache (es. `question_types._config_hash`, cache di material/images)
  includa il testo **effettivo**, così cambiarlo ricalcola solo quando serve.
- Il prompt `recall` cambia `policy` (recall.py ~542, campo `system`): ok, è voluto.

## 3. Migrazione delle aggiunte esistenti (una volta, all'avvio o al primo accesso)
Per ogni vecchia riga `prompt_override:<fase>` (che oggi è un'AGGIUNTA):
- outline/rewrite/review/image_description: nuovo testo = predefinito attuale + "\n\nIstruzioni personalizzate:\n" +
  vecchio testo → salvato sotto la nuova chiave (stesso effetto di oggi).
- recall: la stessa aggiunta va a `recall_quiz`, `recall_mirata`, `recall_vasta`, `recall_eval_mirata`,
  `recall_eval_vasta`, `recall_eval_followup`.
- Poi cancellare la vecchia riga. Chiavi nuove: `prompt_text:<name>`. Idempotente. Test dedicato.

## 4. API (`rt/api/routers/settings.py`)
- `GET /settings/prompts` → lista ordinata di
  `{name, label, group, default, text, customized: bool, default_changed: bool}` (`text` = salvato o predefinito;
  `default_changed` = personalizzato e hash del predefinito diverso da quello salvato). Cambia il response_model:
  aggiornare `frontend/src/api/schema.d.ts` (rigenerazione OpenAPI come fa il progetto).
- `PUT /settings/prompts/{name}` body `{text}`: salva (vuoto o uguale al predefinito = ripristina). 422 su nome ignoto.
- `DELETE /settings/prompts/{name}`: ripristina il predefinito.

## 5. Frontend (`PromptEditorSection` in `frontend/src/components/settings/models.tsx`)
- Select con `<optgroup>` per gruppo, in ordine di registro.
- Textarea con il **testo reale** (`value`, niente `placeholder`), mono, rows 16, autosalvataggio come oggi.
- Testo introduttivo: «Qui vedi il testo completo che RT invia al modello per questa fase. Se lo modifichi, il tuo testo
  sostituisce quello predefinito. Il formato della risposta e i controlli di RT restano comunque attivi.»
- Badge «Predefinito» / «Personalizzato»; pulsante «Ripristina predefinito» (ConfirmDialog) visibile solo se
  personalizzato.
- Se `default_changed`: Alert «Il testo predefinito di questo prompt è cambiato in un aggiornamento di RT. Il tuo
  testo personalizzato resta in uso.» con pulsante «Confronta» che apre un Modal con il nuovo predefinito (sola
  lettura) e «Usa il nuovo predefinito».
- Gruppo «Modello decisionale»: sotto il select una riga «Le domande di rilevanza e prefiltro errori si modificano in
  Modelli decisionali» con link.
- Riga del disclosure in settings.tsx: summary «Testo dei prompt» invece di «Aggiunte ai prompt».

## 6. Test
- `tests/test_prompt_overrides.py`: aggiornare (sostituzione, uguale al predefinito = niente riga, vuoto = ripristina,
  nome ignoto 422, default_changed, migrazione recall → 6 chiavi, review_second_pass ora salvabile).
- Un test che ogni chiamata `effective_system(...)` nel codice usi un nome del registro (grep su `rt/`).
- Test frontend del componente (testo reale in `value`, ripristina, optgroup).
- CHANGELOG: riga in «Novità» della prossima beta: «Istruzioni dei prompt: testo completo modificabile, prompt di recall
  separati per quiz, mirata, vasta e valutazioni, domande del modello decisionale».

Committare sul branch e fare push. Nessun'altra verifica.
