"""Mirate: la domanda non contiene la risposta e la valutazione non chiede ciò che la domanda dà."""
from rt.core.models import GeneratedRecallQuestion, RecallQuestion, RecallQuestionType
from rt.llm.prompts import (
    RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT, RECALL_EVAL_MIRATA_SYSTEM_PROMPT, RECALL_MIRATA_SYSTEM_PROMPT,
    build_recall_eval_followup_user_prompt, build_recall_eval_mirata_user_prompt,
)
from rt.pipeline.recall_checks import answer_leak, question_issue

LEAKY = ("Come potrebbe l'alterazione della barriera intestinale collegare la disbiosi "
         "all'attivazione di una risposta autoimmune contro le cellule beta?")
GOOD = "In che modo un'alterazione del microbiota intestinale potrebbe favorire l'autoimmunità contro le cellule beta?"
CONCEPTS = ["permeabilità della barriera intestinale", "mimetismo molecolare"]


def test_mirata_tiene_risposta_attesa_e_concetti():
    q = GeneratedRecallQuestion.model_validate({"type": "mirata", "question_text": GOOD,
        "risposta_attesa": "  Permeabilità aumentata e mimetismo molecolare. ", "concetti_chiave": CONCEPTS + [" ", "a", "b", "c"]})
    assert q.risposta_attesa == "Permeabilità aumentata e mimetismo molecolare."
    assert q.concetti_chiave == CONCEPTS + ["a", "b"]
    saved = RecallQuestion(id="q1", unit_ids=["4.2"], **q.model_dump())
    assert saved.risposta_attesa and saved.concetti_chiave


def test_altri_tipi_non_hanno_risposta_attesa():
    q = GeneratedRecallQuestion.model_validate({"type": "vasta", "question_text": "Discuti il diabete di tipo 1.",
        "punti": ["Autoimmunità", "Genetica", "Ambiente"], "pregenerated_material": "Scaletta",
        "risposta_attesa": "x", "concetti_chiave": ["y"]})
    assert q.risposta_attesa is None and q.concetti_chiave is None


def test_mirata_vecchia_senza_campi_resta_valida():
    q = GeneratedRecallQuestion.model_validate({"type": "mirata", "question_text": GOOD})
    assert q.risposta_attesa is None and q.concetti_chiave is None
    assert question_issue(q, "microbiota cellule beta autoimmunità") is None


def test_concetto_chiave_nella_domanda_viene_scartato():
    assert answer_leak(LEAKY, ["barriera intestinale"]) == "barriera intestinale"
    assert answer_leak(GOOD, CONCEPTS) is None
    # Radice comune: «mimetico» nomina già «mimetismo».
    assert answer_leak("Perché un epitopo mimetico molecolare attiva i linfociti?", ["mimetismo molecolare"])
    data = {"type": "mirata", "question_text": LEAKY, "concetti_chiave": ["barriera intestinale"]}
    assert question_issue(data, "barriera intestinale disbiosi cellule beta") == "risposta nella domanda"


def test_prompt_generazione_vieta_la_risposta_nella_domanda():
    assert "risposta_attesa" in RECALL_MIRATA_SYSTEM_PROMPT and "concetti_chiave" in RECALL_MIRATA_SYSTEM_PROMPT
    assert "La domanda non contiene la risposta" in RECALL_MIRATA_SYSTEM_PROMPT


def test_valutazione_riceve_risposta_attesa_e_regola_dei_dati():
    assert "I dati della domanda non sono mai una mancanza" in RECALL_EVAL_MIRATA_SYSTEM_PROMPT
    assert "Non chiedere MAI qualcosa che la domanda originale già nomina" in RECALL_EVAL_MIRATA_SYSTEM_PROMPT
    assert "ripeterli nella seconda risposta non aumenta la completezza" in RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT
    p = build_recall_eval_mirata_user_prompt(LEAKY, "Diabete", "testo", "mimetismo molecolare", risposta_attesa="Mimetismo.")
    assert "RISPOSTA ATTESA" in p and "Mimetismo." in p
    assert "RISPOSTA ATTESA" not in build_recall_eval_mirata_user_prompt(LEAKY, "Diabete", "testo", "x")
    f = build_recall_eval_followup_user_prompt(LEAKY, "rif", "a1", "c1", "s1", "fq", "a2", risposta_attesa="Mimetismo.")
    assert "RISPOSTA ATTESA" in f


def test_modifica_a_mano_cancella_la_risposta_attesa(tmp_path):
    from rt.core.models import RecallBank
    from rt.pipeline.recall import load_recall_bank, save_recall_bank
    from rt.services.recall_editing import edit_question
    lesson = tmp_path / "l"; (lesson / ".rt").mkdir(parents=True)
    save_recall_bank(RecallBank(questions=[RecallQuestion(id="q1", type=RecallQuestionType.MIRATA, unit_ids=["1.1"],
        question_text=GOOD, risposta_attesa="R", concetti_chiave=["c"])]), str(lesson))
    edit_question(str(lesson), "q1", question_text=GOOD + " Spiega.")
    q = load_recall_bank(str(lesson)).questions[0]
    assert q.risposta_attesa is None and q.concetti_chiave is None


def test_doppioni_tolti_tra_unita_e_controllo_fallito_tiene_tutto(monkeypatch):
    from unittest.mock import patch
    from rt.core.models import GeneratedRecallQuestion
    from rt.services import recall_rules
    monkeypatch.setenv("RT_RECALL_DUPLICATE_CHECK", "1")
    qs = [GeneratedRecallQuestion.model_validate({"type": "mirata", "question_text": t})
          for t in ("Come si definisce la capacità?", "Da cosa dipende la capacità?", "Che cos'è la capacità di un condensatore?")]
    with patch("rt.llm.client.LLMClient.call_structured", return_value=recall_rules.DuplicateCheck(rejected=[2, 7])) as called:
        kept = recall_rules.filter_duplicates(qs, ["Quale rapporto definisce la capacità?"])
    assert [q.question_text for q in kept] == [qs[0].question_text, qs[1].question_text]
    assert "Quale rapporto definisce la capacità?" in called.call_args.kwargs["prompt"]
    with patch("rt.llm.client.LLMClient.call_structured", side_effect=ValueError("json")):
        assert recall_rules.filter_duplicates(qs, []) == qs
    assert recall_rules.filter_duplicates(qs[:1], []) == qs[:1]  # una sola e pool vuoto: niente chiamata


def test_quiz_con_indizi_di_forma_scartato():
    base = dict(type='quiz', question_text="Quale ione entra durante la depolarizzazione?", correct_index=0)
    assert question_issue({**base, 'options': ['Può entrare il sodio', 'Entra il potassio', 'Entra il cloro', 'Entra il calcio']}) == 'prudenza solo nella corretta'
    assert question_issue({**base, 'options': ['Sodio', 'Sempre il potassio', 'Cloro', 'Calcio']}) == 'assoluti solo nelle sbagliate'
    assert question_issue({**base, 'options': ['Sodio', 'Potassio', 'Cloro', 'Calcio']}) is None


def test_una_domanda_non_valida_non_fa_fallire_le_altre():
    import pytest
    from rt.core.models import RecallGenerationResult
    ok = {"type": "mirata", "question_text": GOOD}
    bad = {"type": "quiz", "question_text": "x?", "options": ["a" * 300, "b", "c", "d"], "correct_index": 0, "pregenerated_material": "m"}
    assert len(RecallGenerationResult.model_validate({"questions": [ok, bad]}).questions) == 1
    with pytest.raises(Exception):
        RecallGenerationResult.model_validate({"questions": [bad]})


def test_riscrittura_quiz_indovinabili_tiene_solo_le_verificate(monkeypatch):
    from types import SimpleNamespace
    from rt.core.config import RTConfig, RecallConfig
    from rt.services import recall_rules
    monkeypatch.setenv("RT_RECALL_GUESS_CHECK", "1")
    monkeypatch.setattr(recall_rules, "load_config", lambda: RTConfig(recall=RecallConfig(quiz_rewrite_check=True)))
    monkeypatch.setattr("rt.pipeline.recall._random.shuffle", lambda items: None)  # ordine stabile: corretta in 0
    q = [SimpleNamespace(type="quiz", question_text="Quale ione entra durante la depolarizzazione del neurone?",
                         options=["Sodio", "Potassio", "Cloro", "Calcio"], correct_index=0, pregenerated_material="Il sodio.")
         for _ in range(2)]
    answers = iter([
        recall_rules.GuessCheck(risposte=[recall_rules.GuessItem(n=0, scelta=0), recall_rules.GuessItem(n=1, scelta=0)]),
        recall_rules.RewrittenQuizzes(items=[recall_rules.RewrittenQuiz(n=n, options=["Sodio", "Litio", "Magnesio", "Zinco"],
                                     pregenerated_material="Entra il sodio; litio, magnesio e zinco no.") for n in (0, 1)]),
        recall_rules.QuizChecks(risposte=[recall_rules.QuizCheck(n=0, scelta=0), recall_rules.QuizCheck(n=1, scelta=0, altre_corrette=[2])]),
    ])
    monkeypatch.setattr(recall_rules, "_llm_call", lambda **kw: next(answers))
    recall_rules.rewrite_guessable(q, "Durante la depolarizzazione entra il sodio. ioni sodio potassio litio")
    assert q[0].options == ["Sodio", "Litio", "Magnesio", "Zinco"]   # verificata: riscritta
    assert q[1].options == ["Sodio", "Potassio", "Cloro", "Calcio"]  # ambigua: resta com'era
    monkeypatch.setattr(recall_rules, "load_config", lambda: RTConfig())  # spento di default
    monkeypatch.setattr(recall_rules, "_llm_call", lambda **kw: (_ for _ in ()).throw(AssertionError("chiamata")))
    recall_rules.rewrite_guessable(q, "testo")


def test_domanda_che_rimanda_a_un_testo_non_visto_viene_scartata():
    from rt.pipeline.recall_checks import question_issue, unseen_text_ref
    from rt.llm import prompts
    assert unseen_text_ref("In che modo differisce la destinazione degli acidi grassi nei due tessuti indicati?")
    assert unseen_text_ref("Come si ricava, per il circuito descritto, la legge della tensione?")
    assert unseen_text_ref("Quale relazione esprime la carica totale di un'armatura nel caso considerato?")
    assert not unseen_text_ref("Quale grandezza è indicata con τ nella soluzione del circuito RC?")
    assert not unseen_text_ref("Come cambia il moto descritto da un'equazione del secondo ordine?")
    assert not unseen_text_ref("In che modo differisce la destinazione degli acidi grassi tra tessuto adiposo e muscolo?")
    q = {"type": "mirata", "question_text": "In che modo differisce la destinazione degli acidi grassi nei due tessuti indicati?",
         "concetti_chiave": ["accumulo come trigliceridi"], "risposta_attesa": "x"}
    assert question_issue(q) == 'rimando al testo'
    for p in (prompts.RECALL_MIRATA_SYSTEM_PROMPT, prompts.RECALL_QUIZ_SYSTEM_PROMPT, prompts.RECALL_VASTA_SYSTEM_PROMPT):
        assert "DOMANDA AUTONOMA" in p
