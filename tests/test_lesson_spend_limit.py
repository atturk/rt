import json
import threading
from unittest.mock import Mock

import pytest

from rt.core.config import JobRoutingConfig, RTConfig, RouteConfig
from rt.llm import deferred
from rt.llm.client import LLMClient, _append_debug_log
from rt.llm.providers.base import NormalizedResponse
from rt.services.jobs import DbJobQueue, JobError
from rt.services.worker import Worker
from tests.test_worker_batch import _FakeBatchProvider, _seed_review_lesson


@pytest.fixture
def spend_job(api_client, rt_db, tmp_path, monkeypatch):
    lesson_dir = _seed_review_lesson(tmp_path)
    queue = DbJobQueue(rt_db)
    provider = _FakeBatchProvider()
    # requests.post è finto e i test ne contano le chiamate: le notifiche di Telegram, che conftest
    # tiene accese, partono se un test precedente ha già caricato i loro gestori.
    monkeypatch.setenv("RT_TELEGRAM_ENABLED", "0")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    monkeypatch.setattr("rt.llm.client.get_provider", lambda _: provider)
    monkeypatch.setattr("rt.llm.providers.get_provider", lambda _: provider)
    original_review = LLMClient.call_structured

    def setup(limit, *, known=True, batch=False, synchronize=False):
        model = "test/known" if known else "test/unknown"
        route = RouteConfig(provider="openrouter", model=model, credential="openrouter", batch=batch)
        cfg_data = {
            "jobs": {"review": JobRoutingConfig(primary=route)},
            "pricing": {"openrouter": {"test/known": {"input_per_million": 0, "output_per_million": 10}}},
            "show_monitor": False,
            "streaming": False,
        }
        if limit is not None:
            cfg_data["pipeline"] = {"lesson_spend_limit_usd": limit}
        cfg = RTConfig(**cfg_data)
        monkeypatch.setattr("rt.core.config.load_config", lambda *a, **kw: cfg)
        monkeypatch.setattr("rt.llm.client.load_config", lambda *a, **kw: cfg)
        monkeypatch.setattr("rt.pipeline.review.load_config", lambda *a, **kw: cfg)

        calls = []
        barrier = threading.Barrier(2)

        def call(client, *args, **kwargs):
            if synchronize and kwargs.get("job_name") == "review":
                with barrier_lock:
                    first_run = len(calls) < 2
                    calls.append(kwargs["unit_id"])
                if first_run:
                    barrier.wait(timeout=5)
            return original_review(client, *args, **kwargs)

        barrier_lock = threading.Lock()
        monkeypatch.setattr(LLMClient, "call_structured", call)
        response = Mock(status_code=200)
        response.json.return_value = {
            "choices": [{"message": {"content": '{"issues": []}'}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 100, "cost": 0.1},
        }
        response.content = json.dumps(response.json.return_value).encode()
        post = Mock(return_value=response)
        monkeypatch.setattr("rt.llm.client.requests.post", post)

        job_id = queue.enqueue("run_phase", lesson_dir, {"phase": "review", "options": {"force": True}})
        return job_id, post

    return setup, queue, provider, lesson_dir


def test_parallel_review_pauses_and_resumes_from_checkpoint(spend_job, api_client):
    setup, queue, _, _ = spend_job
    job_id, post = setup(0.15, synchronize=True)
    paused = Worker(queue, stt="none").run_once()

    assert paused.state == "waiting_for_decision", paused.error
    assert paused.decision["kind"] == "lesson_spend_limit"
    assert paused.decision["payload"]["estimated_spent_usd"] == pytest.approx(0.1)
    post.assert_called_once()

    with pytest.raises(JobError, match="Conferma la spesa"):
        queue.resume(job_id)
    assert Worker(queue, stt="none").run_once() is None
    endpoint = f"/api/v1/jobs/{job_id}/confirm-spend"
    assert api_client.post(endpoint).status_code == 200
    assert api_client.post(endpoint).status_code == 409
    assert queue.get(job_id).payload["options"]["force"] is False
    finished = Worker(queue, stt="none").run_once()
    assert finished.state == "succeeded", finished.error
    assert post.call_count == 2


@pytest.mark.parametrize("limit, expected_state, expected_posts", [
    (0.15, "waiting_for_decision", 0),
    (None, "succeeded", 2),
])
def test_unknown_prices_only_pause_when_enabled(spend_job, limit, expected_state, expected_posts):
    setup, queue, _, _ = spend_job
    _, post = setup(limit, known=False)
    result = Worker(queue, stt="none").run_once()
    assert result.state == expected_state, result.error
    assert post.call_count == expected_posts
    if limit is not None:
        assert result.decision["payload"]["next_unknown_calls"] == 1
        assert result.decision["payload"]["next_estimated_usd"] == 0


def test_counts_previous_lesson_calls_and_reports_unknown_costs(spend_job):
    setup, queue, _, lesson_dir = spend_job
    _, post = setup(0.15)
    _append_debug_log(lesson_dir, {"job": "rewrite", "status": "success", "estimated_cost": 0.1})
    _append_debug_log(lesson_dir, {"job": "outline", "status": "success", "estimated_cost": None})

    job = Worker(queue, stt="none").run_once()

    assert job.state == "waiting_for_decision", job.error
    assert job.decision["payload"]["estimated_spent_usd"] == pytest.approx(0.1)
    assert job.decision["payload"]["unknown_spent_calls"] == 1
    assert job.decision["payload"]["next_unknown_calls"] == 0
    post.assert_not_called()


def test_batch_pause_preserves_submitted_requests(spend_job, api_client):
    setup, queue, provider, lesson_dir = spend_job
    job_id, post = setup(0.15, batch=True)
    other_id = queue.enqueue("example_batch", None, {})
    deferred.put_pending("existing", job_id=other_id, lesson_path=lesson_dir, provider="openrouter",
                         model="test/known:batch", credential_ref="openrouter", base_url=None,
                         request={"messages": [{"role": "user", "content": "Già inviato"}]})
    deferred.mark_submitted(["existing"], "already-sent")
    worker = Worker(queue, stt="none", job_types=["run_phase"])

    paused = worker.run_once()
    assert paused.state == "waiting_for_decision", paused.error
    info = paused.decision["payload"]
    assert info["submitted_batches"] == 1
    assert info["submitted_requests"] == 1
    assert info["submitted_estimated_usd"] > 0
    assert info["next_estimated_usd"] > 0
    assert provider.submitted == []
    assert len(deferred.pending_for_job(job_id)) == 2

    assert api_client.post(f"/api/v1/jobs/{job_id}/confirm-spend").status_code == 200
    waiting = worker.run_once()
    assert waiting.state == "waiting_for_provider", waiting.error
    [batch] = provider.submitted
    queue.settle_provider_batch(batch["batch_id"], "completed", {
        request["custom_id"]: NormalizedResponse(
            content='{"issues": []}', provider="openrouter", model=batch["model"], finish_reason="stop",
        )
        for request in batch["requests"]
    })
    finished = worker.run_once()
    assert finished.state == "succeeded", finished.error
    assert deferred.get("existing").state == "submitted"
    post.assert_not_called()


@pytest.mark.parametrize("limit, before_pause", [(0.01, 0), (0.15, 1)])
def test_confirmation_finishes_forced_review_even_with_old_results(spend_job, limit, before_pause):
    from rt.pipeline.review import run_review

    setup, queue, _, path = spend_job
    run_review(path, force=True, force_mock=True)
    job_id, post = setup(limit)
    worker = Worker(queue, stt="none", job_types=["run_phase"])
    paused = worker.run_once()
    assert paused.state == "waiting_for_decision", paused.error
    assert post.call_count == before_pause
    queue.resume(job_id, confirm_spend=True)
    finished = worker.run_once()
    assert finished.state == "succeeded", finished.error
    assert post.call_count == 2


def test_empty_response_cost_survives_pause(spend_job):
    from rt.db.llm_calls import load_entries

    setup, queue, _, path = spend_job
    _, post = setup(0.15)
    post.return_value.json.return_value["choices"][0]["message"]["content"] = ""
    post.return_value.content = json.dumps(post.return_value.json.return_value).encode()
    paused = Worker(queue, stt="none").run_once()
    assert paused.state == "waiting_for_decision", paused.error
    assert paused.decision["payload"]["estimated_spent_usd"] == pytest.approx(0.1)
    assert [entry["estimated_cost"] for entry in load_entries(path)] == [0.1]


@pytest.mark.parametrize("stage", ["rewrite", "review"])
def test_classifier_does_not_hide_spend_pause(tmp_path, monkeypatch, stage):
    from rt.core.config import JevConfig
    from rt.llm.errors import SpendLimitReached
    from rt.services import classifier, question_types, section_labels, unit_relevance
    from tests.test_jev_prefilter import setup_mock_lesson

    path = setup_mock_lesson(tmp_path, num_units=2)
    cfg = RTConfig(jev=JevConfig(relevance_mode="shadow", relevance_model="typesafe/jev-1.13"))
    for service in (classifier, question_types, section_labels, unit_relevance):
        monkeypatch.setattr(service, "load_config", lambda: cfg)
    monkeypatch.setattr("rt.llm.jev_client.classifier_job_available", lambda _: (True, None))
    monkeypatch.setattr("rt.llm.jev_client.call_jev", Mock(side_effect=SpendLimitReached("job")))
    classify = classifier.classify_units if stage == "rewrite" else unit_relevance.refresh
    with pytest.raises(SpendLimitReached):
        classify(path)


def test_batch_uses_route_price_before_submission(spend_job):
    from rt.core import config
    from rt.llm.pricing import ModelPricing

    setup, queue, provider, _ = spend_job
    setup(0.2, batch=True)
    config.load_config().jobs["review"].primary.pricing = ModelPricing(input_per_million=0, output_per_million=100)
    paused = Worker(queue, stt="none").run_once()
    assert paused.state == "waiting_for_decision", paused.error
    assert paused.decision["payload"]["next_estimated_usd"] > 0.2
    assert not provider.submitted


@pytest.mark.parametrize("classifier", [False, True])
def test_bad_provider_usage_releases_reservation(spend_job, rt_db, classifier):
    from rt.core import config
    from rt.llm.jev_client import JevChoiceQuestion, call_jev
    from rt.llm.spend_limit import use_spend_limit

    setup, _, _, path = spend_job
    job_id, post = setup(0.15)
    response = post.return_value
    response.json.return_value["usage"] = {"input_tokens": "dato non valido", "output_tokens": 1}
    response.content = json.dumps(response.json.return_value).encode()
    with use_spend_limit(0.15, rt_db, config.load_config().pricing, job_id) as limit:
        with pytest.raises((TypeError, ValueError)):
            if classifier:
                call_jev("Testo", {"tipo": JevChoiceQuestion(instructions="Scegli", criteria={"a": "A"})},
                         job_name="classifier", lesson_dir=path, model="test/known", credential="openrouter")
            else:
                LLMClient().call_structured("Testo", "Sistema", RTConfig, job_name="review",
                                            lesson_dir=path, max_retries=0)
        post.assert_called_once()
        assert limit._in_flight == 0
