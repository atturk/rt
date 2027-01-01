from datetime import datetime

import pytest

from rt.core.models import RecallAnswer, RecallBank, RecallEvaluation, RecallQuestion, RecallQuestionStatus, ScienceIssue
from rt.pipeline.recall import load_recall_bank, save_recall_bank
from rt.pipeline.review import save_science_issues
from rt.services.jobs import DbJobQueue
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline
from tests.offline_network import block_external_network  # noqa: F401


DAILY = "/api/v1/recall/daily"
PREFERENCE = "/api/v1/preferences/recall.daily"


@pytest.fixture
def lessons(api_client, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    paths = [make_lesson(root), make_lesson(root, name="2025-01-02 BIOCHIMICA seconda")]
    for path in paths:
        run_mock_pipeline(path)
    from rt.services.lesson_service import resolve_lesson_dir
    return {lid: resolve_lesson_dir(lid) for lid in sorted(
        row["id"] for row in api_client.get("/api/v1/lessons").json()
    )}


def question(qid, kind="quiz", **fields):
    if kind == "quiz":
        fields.update(options=["Una", "Due", "Tre", "Quattro"], correct_index=0)
    return RecallQuestion(
        id=qid, type=kind, unit_ids=["1.1"], question_text=f"Domanda {qid}?",
        status="answered", **fields,
    )


def attempt(qid, day, outcome=None, text="Una", **fields):
    return RecallAnswer(question_id=qid, answered_at=f"2025-03-{day}T08:00:00",
                        answer_text=text, outcome=outcome, **fields)


@pytest.fixture
def clock(monkeypatch):
    class Clock(datetime):
        current = datetime(2025, 3, 10, 12)

        @classmethod
        def now(cls, tz=None):
            return cls.current

    import rt.pipeline.recall
    import rt.core.models
    monkeypatch.setattr(rt.pipeline.recall, "datetime", Clock)
    monkeypatch.setattr(rt.core.models, "datetime", Clock)
    return Clock


def freeze_daily(monkeypatch, clock):
    import rt.services.recall_daily
    monkeypatch.setattr(rt.services.recall_daily, "datetime", clock)


def items(client, **params):
    response = client.get(DAILY, params=params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def action(lesson_id, qid, operation):
    return f"/api/v1/lessons/{lesson_id}/recall/daily/{qid}/{operation}"


def test_daily_uses_latest_completed_attempt_across_lessons(api_client, lessons, clock, monkeypatch, rt_db):
    first, second = lessons
    save_recall_bank(RecallBank(
        questions=[
            question("quiz"), question("pending-review", da_verificare=True),
            question("discarded").model_copy(update={"status": RecallQuestionStatus.DISCARDED}),
            question("unanswered"), question("future"),
        ],
        answers=[
            attempt("quiz", "08", "sbagliata", "Due"), attempt("quiz", "07", "corretta"),
            attempt("quiz", "09", text="", vote="up"), attempt("pending-review", "01", "corretta"),
            attempt("discarded", "01", "sbagliata"), attempt("future", "09", "corretta"),
        ],
    ), lessons[first])
    save_recall_bank(RecallBank(
        questions=[question("quiz"), question("custom", "personalizzata", custom_type="esercizio"),
                   question("legacy", "vasta", pregenerated_material="Origine\nFunzione\nRegolazione")],
        answers=[attempt("quiz", "01"), attempt("custom", "07", "parziale"),
                 attempt("custom", "09", text="Si avvia", rounds=[{"answer_text": "Si avvia"}]),
                 attempt("legacy", "02", "corretta")],
    ), lessons[second])
    freeze_daily(monkeypatch, clock)

    def unexpected(*args, **kwargs):
        pytest.fail("Il calendario non deve accodare job o invocare un modello")

    queue = DbJobQueue(rt_db)
    jobs = {job.id for job in queue.list()}
    monkeypatch.setattr(DbJobQueue, "enqueue", unexpected)
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", unexpected)
    result = items(api_client, materia=" biochimica ")
    assert [(row["lesson_id"], row["question_id"], row["due_on"], row["outcome"], row["interval_days"])
            for row in result] == [
        (second, "quiz", "2025-03-08", "corretta", 7),
        (first, "quiz", "2025-03-09", "sbagliata", 1),
        (second, "legacy", "2025-03-09", "corretta", 7),
        (second, "custom", "2025-03-10", "parziale", 3),
    ]
    assert items(api_client, materia="ANATOMIA") == []
    save_science_issues([
        ScienceIssue(id="sci_099999", type="ERR_CONCETTUALE", severity="high",
                     unit_id="1.1", claim="Dato da verificare", reason="Correzione pendente"),
    ], lessons[first])
    assert all(row["lesson_id"] != first for row in items(api_client))
    assert api_client.post(action(first, "quiz", "start")).status_code == 404
    assert api_client.post(action(first, "quiz", "postpone")).status_code == 404
    opened = api_client.post(action(second, "legacy", "start"))
    assert opened.status_code == 200, opened.text
    assert opened.json()["punti"] is None
    assert opened.json()["saved_evaluation"] is None
    assert api_client.post(action(second, "legacy", "start")).status_code == 200
    assert {job.id for job in queue.list()} == jobs


def test_daily_keeps_schedule_when_vasta_is_converted(api_client, lessons, clock, monkeypatch):
    from rt.services.recall_vasta_split import split_legacy_vasta

    first = next(iter(lessons))
    path = lessons[first]
    legacy = question("vasta", "vasta", pregenerated_material="Origine\nFunzione\nRegolazione")
    legacy.question_text = "Come funzionano gli enzimi, con particolare riferimento a origine, funzione e regolazione?"
    legacy.status = RecallQuestionStatus.PENDING
    save_recall_bank(RecallBank(questions=[legacy], answers=[attempt("vasta", "07", "parziale")]), path)
    freeze_daily(monkeypatch, clock)
    previous, = items(api_client)
    assert split_legacy_vasta(path, force_mock=True) == {"converted": 1, "failed": 0}
    after, = items(api_client)
    assert after["question_id"] == previous["question_id"]
    assert after["due_on"] == previous["due_on"]
    assert after["question_text"] != previous["question_text"]
    opened = api_client.post(action(first, "vasta", "start"))
    assert opened.status_code == 200, opened.text
    assert opened.json()["punti"] == load_recall_bank(path).questions[0].punti
    assert len(opened.json()["punti"]) >= 3
    assert opened.json()["saved_evaluation"] is None


def test_daily_postpone_resume_and_disable(api_client, lessons, clock, monkeypatch):
    first, second = lessons
    for path in lessons.values():
        save_recall_bank(RecallBank(questions=[question("quiz")],
                                   answers=[attempt("quiz", "08", "sbagliata", "Due")]), path)
    assert api_client.get(DAILY).json()["enabled"] is True
    freeze_daily(monkeypatch, clock)
    assert len(items(api_client)) == 2
    for _ in range(2):
        assert api_client.post(action(first, "quiz", "postpone")).status_code == 204
    assert [row["lesson_id"] for row in items(api_client)] == [second]
    assert api_client.post(action(first, "quiz", "start")).status_code == 404

    assert api_client.put(PREFERENCE, json=False).status_code == 204

    def unexpected_read(*args, **kwargs):
        pytest.fail("A ripasso spento il calendario non deve leggere le lezioni o il banco")

    with monkeypatch.context() as disabled:
        disabled.setattr("rt.services.recall_daily.list_lessons", unexpected_read)
        disabled.setattr("rt.services.recall_daily.load_recall_bank", unexpected_read)
        assert api_client.get(DAILY).json() == {"enabled": False, "items": []}
        assert api_client.post(action(second, "quiz", "postpone")).status_code == 409
        assert api_client.post(action(second, "quiz", "start")).status_code == 409
    assert load_recall_bank(lessons[second]).questions[0].status == "answered"
    assert api_client.delete(PREFERENCE).status_code == 204
    assert [row["lesson_id"] for row in items(api_client)] == [second]

    clock.current = datetime(2025, 3, 11, 12)
    rows = items(api_client)
    assert [(row["lesson_id"], row["due_on"], row["postponed"]) for row in rows] == [
        (second, "2025-03-09", False), (first, "2025-03-11", True),
    ]
    opened = api_client.post(action(first, "quiz", "start")).json()
    # Già risposta: resta «posta» finché non arriva la nuova risposta.
    assert opened["status"] == "answered" and opened["correct_index"] is None
    assert load_recall_bank(lessons[first]).questions[0].round_open is True
    result = api_client.post(f"/api/v1/lessons/{first}/recall/answer",
                             json={"question_id": "quiz", "choice": 0})
    assert result.json()["correct"] is True
    assert load_recall_bank(lessons[first]).questions[0].round_open is False
    assert [row["lesson_id"] for row in items(api_client)] == [second]
    clock.current = datetime(2025, 3, 18, 12)
    assert [row["due_on"] for row in items(api_client)] == ["2025-03-09", "2025-03-18"]


def test_daily_open_answer_does_not_generate_variants(api_client, lessons, clock, monkeypatch, rt_db):
    from rt.services.worker import Worker

    first = next(iter(lessons))
    path = lessons[first]
    custom = question("custom", "personalizzata", custom_type="esercizio", template_id="template_1")
    save_recall_bank(RecallBank(questions=[custom], answers=[attempt("custom", "01", "corretta")]), path)
    freeze_daily(monkeypatch, clock)
    assert api_client.post(action(first, "custom", "start")).status_code == 200
    variants = []
    monkeypatch.setattr("rt.services.recall_service.maybe_enqueue_dopo_variants",
                        lambda *args, **kwargs: variants.append(args))
    monkeypatch.setattr("rt.pipeline.recall.evaluate_recall_answer",
                        lambda *args, **kwargs: RecallEvaluation("Risposta corretta.", outcome="corretta"))
    endpoint = f"/api/v1/lessons/{first}/recall"
    response = api_client.post(f"{endpoint}/answer", params={"daily_review": True},
                               json={"question_id": "custom", "answer": "Risposta di prova", "mock": True})
    assert response.status_code == 202, response.text
    assert Worker(DbJobQueue(rt_db), worker_id="w", mock=True).run_once() is not None
    bank = load_recall_bank(path)
    assert len(bank.answers) == 2 and bank.answers[-1].outcome
    reopened = api_client.post(action(first, "custom", "start"))
    assert reopened.status_code == 200 and reopened.json()["saved_evaluation"]["evaluation"]
    assert api_client.post(f"{endpoint}/seen", params={"daily_review": True},
                           json={"question_id": "custom"}).status_code == 200
    assert variants == []
    assert load_recall_bank(path).questions[0].status == "answered"
    assert api_client.post(action(first, "custom", "start")).status_code == 404


def test_daily_uses_answered_copy_of_legacy_duplicate(api_client, lessons, clock, monkeypatch):
    first = next(iter(lessons))
    path = lessons[first]
    answered = question("recall_000001")
    duplicate = answered.model_copy(update={"status": RecallQuestionStatus.PENDING,
                                             "question_text": "Domanda mai posta?"})
    save_recall_bank(RecallBank(questions=[answered, duplicate],
                                answers=[attempt(answered.id, "08", "sbagliata")]), path)
    freeze_daily(monkeypatch, clock)
    item, = items(api_client)
    assert item["question_text"] == answered.question_text
    assert [q.id for q in load_recall_bank(path).questions] == [answered.id, answered.id]
    opened = api_client.post(action(first, answered.id, "start"))
    assert opened.status_code == 200 and opened.json()["question_text"] == answered.question_text
    stored, other = load_recall_bank(path).questions
    assert stored.status == "answered" and stored.round_open and other.status == "pending" and other.id != stored.id


def search(client, **params):
    response = client.get(f"{DAILY}/questions", params=params)
    assert response.status_code == 200, response.text
    return [(i["lesson_id"], i["question_id"], i["due"], i["seen"], i["outcome"]) for i in response.json()["items"]]


def test_daily_question_search_and_practice(api_client, lessons, clock, monkeypatch):
    first, second = lessons
    unseen = question("mai", "mirata").model_copy(update={"status": RecallQuestionStatus.PENDING})
    save_recall_bank(RecallBank(
        questions=[question("recente"), unseen, question("dubbia", da_verificare=True),
                   question("via").model_copy(update={"status": RecallQuestionStatus.DISCARDED})],
        answers=[attempt("recente", "09", "corretta", text="Perché è così")],
    ), lessons[first])
    save_recall_bank(RecallBank(
        questions=[question("scaduta")], answers=[attempt("scaduta", "05", "sbagliata", text="Due")],
    ), lessons[second])
    freeze_daily(monkeypatch, clock)
    due, recent, new = ((second, "scaduta", True, True, "sbagliata"), (first, "recente", False, True, "corretta"),
                        (first, "mai", False, False, None))
    assert search(api_client) == [due, recent, new]
    assert search(api_client, visibility="unseen") == [new]
    assert search(api_client, visibility="seen", outcome="corretta") == [recent]
    assert search(api_client, schedule="due") == [due]
    assert search(api_client, q="PERCHE cosi") == [recent]
    assert search(api_client, q="quattro scaduta") == [due]
    plain, full = (api_client.get("/api/v1/recall/daily/questions", params={"texts": texts}).json()["items"] for texts in (False, True))
    assert all(item["options"] is None and item["responses"] is None for item in plain)
    found = {item["question_id"]: item for item in full}
    assert found["scaduta"]["options"] and "Due" in found["scaduta"]["responses"] and found["scaduta"]["answered_on"]
    assert found["mai"]["responses"] == [] and found["mai"]["answered_on"] is None
    assert api_client.get(f"{DAILY}/questions", params={"outcome": "boh"}).status_code == 422

    # Fuori scadenza si apre solo scegliendola dai filtri; aprirla non tocca esito e calendario.
    assert api_client.post(action(first, "recente", "start")).status_code == 404
    opened = api_client.post(action(first, "recente", "start"), params={"practice": True})
    assert opened.status_code == 200 and opened.json()["id"] == "recente"
    bank = load_recall_bank(lessons[first])
    assert next(q for q in bank.questions if q.id == "recente").status == RecallQuestionStatus.ANSWERED
    assert len(bank.answers) == 1
    assert recent in search(api_client)
    assert api_client.post(action(first, "via", "start"), params={"practice": True}).status_code == 404

    assert api_client.post(action(second, "scaduta", "postpone")).status_code == 204
    assert search(api_client, schedule="due") == []
    # A ripasso giornaliero spento spariscono solo le scadenze: ricerca e ripasso restano.
    api_client.put(PREFERENCE, json=False)
    answer = api_client.get(f"{DAILY}/questions").json()
    assert answer["enabled"] is False and len(answer["items"]) == 3
    assert not any(item["due"] for item in answer["items"])
    assert api_client.post(action(second, "scaduta", "start")).status_code == 409
    assert api_client.post(action(second, "scaduta", "start"), params={"practice": True}).status_code == 200


def test_question_list_fields_threshold_and_excluded_units(api_client, lessons, clock, monkeypatch):
    first, second = lessons
    low = question("sotto-soglia", "mirata")
    custom = question("caso", "personalizzata", custom_type="caso-clinico").model_copy(
        update={"status": RecallQuestionStatus.PENDING, "unit_ids": ["1.2"]})
    opened = question("aperta").model_copy(update={"status": RecallQuestionStatus.ASKED, "unit_ids": ["1.2"]})
    save_recall_bank(RecallBank(
        questions=[low, custom, opened],
        answers=[attempt("sotto-soglia", "09", "parziale", text="Quasi", evaluation="Manca un pezzo.",
                         correttezza=90, completezza=70, attinenza=95)],
        unit_selection={"selected": ["1.1"], "known": ["1.1", "1.2"]},
    ), lessons[first])
    save_recall_bank(RecallBank(questions=[question("b")], answers=[
        attempt("b", "01", "corretta"), attempt("b", "02", "sbagliata", text="Due")]), lessons[second])
    freeze_daily(monkeypatch, clock)
    assert api_client.put(f"/api/v1/lessons/{second}/study/units/1.1", json={"status": "ignorata"}).status_code < 300
    rows = {row["question_id"]: row for row in api_client.get(f"{DAILY}/questions").json()["items"]}
    # «Parziale» sotto la soglia (85%) conta come sbagliata, come nel pannello della lezione.
    assert rows["sotto-soglia"]["outcome"] == "sbagliata" and rows["sotto-soglia"]["answers"] == 1
    assert rows["caso"] | {"question_text": ""} == {
        "lesson_id": first, "question_id": "caso", "question_text": "", "type": "caso-clinico", "unit_ids": ["1.2"],
        "due": False, "due_on": None, "seen": False, "open": False, "outcome": None, "answers": 0, "excluded": True,
            "answered_on": None, "options": None, "responses": None}
    assert rows["aperta"]["open"] is True and rows["aperta"]["seen"] is False
    assert rows["b"]["due_on"] == "2025-03-03" and rows["b"]["excluded"] is True and rows["b"]["answers"] == 2
    assert rows["sotto-soglia"]["excluded"] is False


def test_skip_keeps_previous_state(api_client, lessons):
    first = next(iter(lessons))
    new = question("nuova").model_copy(update={"status": RecallQuestionStatus.PENDING})
    save_recall_bank(RecallBank(questions=[question("vecchia"), new], answers=[attempt("vecchia", "08", "corretta")]),
                     lessons[first])
    for qid, opened, after in (("vecchia", "answered", "answered"), ("nuova", "asked", "pending")):
        response = api_client.post(action(first, qid, "start"), params={"practice": True})
        assert response.json()["status"] == opened
        assert api_client.post(f"/api/v1/lessons/{first}/recall/skip", json={"question_id": qid}).status_code == 200
        stored = next(q for q in load_recall_bank(lessons[first]).questions if q.id == qid)
        assert stored.status == after and stored.round_open is False


def test_refill_only_when_asked(api_client, lessons, monkeypatch):
    first = next(iter(lessons))
    new = question("nuova").model_copy(update={"status": RecallQuestionStatus.PENDING})
    save_recall_bank(RecallBank(questions=[new]), lessons[first])
    calls = []
    monkeypatch.setattr("rt.api.routers.recall._refill_later", lambda *args, **kwargs: calls.append(args[1].id))
    assert api_client.post(action(first, "nuova", "start"), params={"practice": True}).status_code == 200
    assert calls == []
    assert api_client.post(action(first, "nuova", "start"), params={"practice": True, "refill": True}).status_code == 200
    assert calls == ["nuova"]


def test_correct_answers_stretch_the_interval(api_client, lessons, clock, monkeypatch):
    first = next(iter(lessons))

    def answers(qid, *given):
        return [RecallAnswer(question_id=qid, answered_at=f"2025-{day}T08:00:00", answer_text="x", outcome=outcome)
                for day, outcome in given]

    good, bad, half = "corretta", "sbagliata", "parziale"
    banks = {
        "una": (answers("una", ("01-01", good)), 7),
        "due": (answers("due", ("01-01", good), ("01-08", good)), 16),
        "tre": (answers("tre", ("01-01", good), ("01-08", good), ("01-24", good)), 35),
        "quattro": (answers("quattro", ("01-01", good), ("01-08", good), ("01-24", good), ("02-28", good)), 35),
        # Ripetuta prima della scadenza: riparte il conto dei giorni, non cresce l'intervallo.
        "presto": (answers("presto", ("01-01", good), ("01-01", good), ("01-05", good)), 7),
        "errore": (answers("errore", ("01-01", good), ("01-08", good), ("01-24", bad)), 1),
        "ripresa": (answers("ripresa", ("01-01", good), ("01-08", good), ("01-24", half), ("01-27", good)), 7),
    }
    save_recall_bank(RecallBank(questions=[question(qid) for qid in banks],
                                answers=[a for given, _ in banks.values() for a in reversed(given)]), lessons[first])
    clock.current = datetime(2025, 6, 1, 12)
    freeze_daily(monkeypatch, clock)
    assert {row["question_id"]: row["interval_days"] for row in items(api_client)} == {
        qid: days for qid, (_, days) in banks.items()}
    clock.current = datetime(2025, 1, 23, 12)
    assert "due" not in {row["question_id"] for row in items(api_client)}
    clock.current = datetime(2025, 1, 24, 7)
    assert "due" in {row["question_id"] for row in items(api_client)}


def test_done_today_counts_only_due_questions(api_client, lessons, clock, monkeypatch):
    first = next(iter(lessons))
    save_recall_bank(RecallBank(
        questions=[question(qid) for qid in ("scaduta", "rifatta", "nuova", "anticipata", "rinviata", "attesa")],
        answers=[
            attempt("scaduta", "01", "corretta"), attempt("scaduta", "10", "corretta"),
            attempt("rifatta", "01", "sbagliata"), attempt("rifatta", "10", "sbagliata"), attempt("rifatta", "10", "corretta"),
            attempt("nuova", "10", "corretta"),
            attempt("anticipata", "08", "corretta"), attempt("anticipata", "10", "corretta"),
            attempt("rinviata", "01", "corretta"), attempt("attesa", "01", "corretta"),
        ]), lessons[first])
    freeze_daily(monkeypatch, clock)

    def done():
        return api_client.get(f"{DAILY}/questions").json()["done_today"]

    assert done() == 2
    assert api_client.post(action(first, "rinviata", "postpone")).status_code == 204
    assert api_client.post(f"/api/v1/lessons/{first}/recall/answer", json={"question_id": "attesa", "choice": 0}).status_code == 200
    assert done() == 3
    api_client.put(PREFERENCE, json=False)
    assert done() == 0
