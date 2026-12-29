"""
tests/test_db_sync.py
RT4-B2: indicizzazione iniziale delle lezioni, dual-write dalle scritture di info.yaml,
manifest e ledger, confronto DB/file (rt db check) e funzionamento senza DB o con DB rotto.
"""
import json
import os
import shutil
from hashlib import sha256
from pathlib import Path

import pytest

from rt.storage import fs

from rt.core.manifest import init_or_update_manifest
from rt.core.state import WorkflowState, transition_to
from rt.db.engine import get_database, reset_database_cache
from rt.db.repositories import DecisionRepository, IssueRepository, LessonRepository, PhaseRunRepository
from rt.db.session import session_scope
from rt.db.sync import check_all, sync_all
from rt.pipeline.ledger import get_ledger_path, record_decision
from rt.services.errors import Conflict
from tests.golden_support import AUDIO_LESSON_NAME, LESSON_NAME, load_golden, scenario_audio_full


def _make_lesson(root, name, materia="BIOCHIMICA", decisions=0, issues=0):
    lesson_dir = os.path.join(root, name)
    state = os.path.join(lesson_dir, "_state")
    os.makedirs(state)
    with open(os.path.join(state, "info.yaml"), "w", encoding="utf-8") as f:
        f.write(f"data: '2026-09-0{len(name) % 9 + 1}'\nmateria: {materia.lower()}\ntitolo: '{name}'\n"
                f"argomenti: Lipidi\nfase_corrente: preparato\nstato: preparato\n")
    with open(os.path.join(state, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"lesson_id": name, "lesson_dir": lesson_dir, "date": "2026-09-01", "subject": materia,
                   "current_state": "preparato", "created_at": "x", "updated_at": "x",
                   "phase_records": {"prepare": {"status": "VALID", "source_fingerprint": "abc",
                                                 "processor_version": "prepare_v1.0", "updated_at": "t1"},
                                     "outline": {"status": "STALE", "stale_reason": "input cambiato"}}}, f)
    if issues:
        with open(os.path.join(state, "science_issues.json"), "w", encoding="utf-8") as f:
            json.dump([{"id": f"sci_{i:06d}", "type": "ERR_CONCETTUALE", "severity": "high", "unit_id": "u1",
                        "claim": "c", "reason": "r"} for i in range(issues)], f)
    if decisions:
        with open(os.path.join(state, "review_decisions.json"), "w", encoding="utf-8") as f:
            json.dump({"schema_version": "1.0", "decisions": [
                {"issue_id": f"sci_{i:06d}", "decision": "accepted", "resolved_text": "t",
                 "resolved_by": "user", "timestamp": f"2026-09-01T10:00:0{i}"} for i in range(decisions)]}, f)
    return lesson_dir


@pytest.fixture
def lessons(tmp_path):
    root = tmp_path / "lezioni"
    root.mkdir()
    dirs = [
        _make_lesson(str(root), "[2026-09-01] BIOCHIMICA - Lipidi", issues=3, decisions=2),
        _make_lesson(str(root), "[2026-09-02] FISIOLOGIA - Rene", materia="Fisiologia"),
        _make_lesson(str(root), "[2026-09-03] ANATOMIA - Cuore", issues=1),
    ]
    (root / "non una lezione").mkdir()
    return str(root), dirs


def _file_snapshot(dirs):
    snap = {}
    for d in dirs:
        for dirpath, _, files in os.walk(d):
            for name in files:
                path = os.path.join(dirpath, name)
                with open(path, "rb") as f:
                    snap[path] = f.read()
    return snap


def test_sync_imports_all_lessons_without_touching_files(rt_db, lessons):
    root, dirs = lessons
    before = _file_snapshot(dirs)
    assert sync_all(rt_db, root) == {"synced": 3, "errors": []}
    assert _file_snapshot(dirs) == before
    with session_scope(rt_db) as s:
        rows = LessonRepository(s).list_all(under_root=root)
        assert [r.folder_name for r in rows] == sorted(os.path.basename(d) for d in dirs)
        lipidi = LessonRepository(s).get_by_path(dirs[0])
        assert lipidi.materia == "BIOCHIMICA" and lipidi.workflow_state == "preparato"
        runs = PhaseRunRepository(s).for_lesson(lipidi)
        assert runs["prepare"].status == "VALID" and runs["prepare"].source_fingerprint == "abc"
        assert runs["outline"].stale_reason == "input cambiato"
        assert len(IssueRepository(s).for_lesson(lipidi)) == 3
        assert [d.issue_id for d in DecisionRepository(s).active(lipidi)] == ["sci_000000", "sci_000001"]
    assert check_all(rt_db, root) == []


def test_sync_is_idempotent(rt_db, lessons):
    root, dirs = lessons
    sync_all(rt_db, root)
    sync_all(rt_db, root)
    with session_scope(rt_db) as s:
        lesson = LessonRepository(s).get_by_path(dirs[0])
        assert len(DecisionRepository(s).active(lesson)) == 2
        assert len(LessonRepository(s).list_all()) == 3
    assert check_all(rt_db, root) == []


@pytest.mark.parametrize("corruption", ["truncated", "missing_issue_id", "unknown_decision", "missing_decisions"])
def test_corrupt_ledger_preserves_active_decisions_until_repaired(rt_db, lessons, corruption):
    root, dirs = lessons
    lesson_dir = dirs[0]
    path = Path(get_ledger_path(lesson_dir))
    original = path.read_bytes()

    def db_state():
        with session_scope(rt_db) as session:
            lesson = LessonRepository(session).get_by_path(lesson_dir)
            rows = DecisionRepository(session).active(lesson)
            return lesson.ledger_sha, [(row.id, row.issue_id, row.decision) for row in rows]

    sync_all(rt_db, root)
    last_valid = db_state()
    assert last_valid[0] == sha256(original).hexdigest()
    assert len(last_valid[1]) == 2
    data = json.loads(original)
    if corruption == "missing_issue_id":
        del data["decisions"][1]["issue_id"]
    elif corruption == "unknown_decision":
        data["decisions"][1]["decision"] = "sconosciuta"
    elif corruption == "missing_decisions":
        del data["decisions"]
    damaged = original[:-1] if corruption == "truncated" else json.dumps(data).encode()
    path.write_bytes(damaged)

    sync_all(rt_db, root)
    assert db_state() == last_valid
    with pytest.raises(Conflict, match="Ripristina una copia valida"):
        record_decision(lesson_dir, "sci_000002", "edited")
    assert path.read_bytes() == damaged
    assert db_state() == last_valid

    data = json.loads(original)
    data["decisions"][1]["decision"] = "rejected"
    repaired = json.dumps(data).encode()
    path.write_bytes(repaired)
    sync_all(rt_db, root)
    ledger_sha, rows = db_state()
    assert ledger_sha == sha256(repaired).hexdigest()
    assert [(issue_id, decision) for _, issue_id, decision in rows] == [
        ("sci_000000", "accepted"), ("sci_000001", "rejected"),
    ]
    record_decision(lesson_dir, "sci_000002", "edited")
    assert len(json.loads(path.read_bytes())["decisions"]) == 3

    empty = b'{"schema_version":"1.0","decisions":[]}'
    path.write_bytes(empty)
    sync_all(rt_db, root)
    assert db_state() == (sha256(empty).hexdigest(), [])


def test_check_reports_differences(rt_db, lessons):
    root, dirs = lessons
    sync_all(rt_db, root)
    # modifiche fatte a mano, senza passare da RT (quindi senza dual-write)
    with open(os.path.join(dirs[1], "_state", "info.yaml"), "a", encoding="utf-8") as f:
        f.write("titolo_extra: x\n")
    path = os.path.join(dirs[1], "_state", "info.yaml")
    text = open(path, encoding="utf-8").read().replace("fase_corrente: preparato", "fase_corrente: completato")
    open(path, "w", encoding="utf-8").write(text)
    os.remove(get_ledger_path(dirs[0]))
    new = _make_lesson(root, "[2026-09-04] CHIMICA - Acidi")
    diffs = check_all(rt_db, root)
    joined = "\n".join(diffs)
    assert "workflow_state" in joined
    assert "decisioni diverse" in joined
    assert os.path.basename(new) + ": lezione assente dal database" in joined
    sync_all(rt_db, root)
    assert check_all(rt_db, root) == []


def test_dual_write_follows_state_manifest_and_ledger(rt_db, lessons):
    root, dirs = lessons
    lesson_dir = dirs[1]
    transition_to(os.path.join(lesson_dir, "_state", "info.yaml"), WorkflowState.OUTLINE_VALIDATED, allow_force=True)
    with session_scope(rt_db) as s:
        assert LessonRepository(s).get_by_path(lesson_dir).workflow_state == "outline_validata"
    init_or_update_manifest(lesson_dir, "x", "2026-09-02", "FISIOLOGIA", "outline_validata",
                            phase_records={"outline": {"status": "VALID", "source_fingerprint": "f2"}})
    record_decision(lesson_dir, "sci_000009", "rejected", resolved_text="claim", channel="cli", actor="user")
    with session_scope(rt_db) as s:
        lesson = LessonRepository(s).get_by_path(lesson_dir)
        assert PhaseRunRepository(s).for_lesson(lesson)["outline"].status == "VALID"
        assert [(d.issue_id, d.channel) for d in DecisionRepository(s).active(lesson)] == [("sci_000009", "cli")]
    # la lezione mai sincronizzata a mano risulta comunque allineata grazie al dual-write
    assert not [d for d in check_all(rt_db, root) if os.path.basename(lesson_dir) in d]


def test_without_database_nothing_changes(lessons, monkeypatch, tmp_path):
    root, dirs = lessons
    path = tmp_path / "assente" / "rt.db"
    monkeypatch.setenv("RT_DATABASE_URL", f"sqlite:///{path}")
    reset_database_cache()
    record_decision(dirs[1], "sci_1", "accepted", resolved_text="t")
    transition_to(os.path.join(dirs[1], "_state", "info.yaml"), WorkflowState.OUTLINE_VALIDATED, allow_force=True)
    assert not path.exists()


def test_broken_database_does_not_break_writes(lessons, monkeypatch, tmp_path, caplog):
    root, dirs = lessons
    path = tmp_path / "rt.db"
    path.write_bytes(b"garbage" * 1000)
    monkeypatch.setenv("RT_DATABASE_URL", f"sqlite:///{path}")
    reset_database_cache()
    record_decision(dirs[1], "sci_1", "accepted", resolved_text="t")
    with open(get_ledger_path(dirs[1]), encoding="utf-8") as f:
        assert json.load(f)["decisions"][0]["issue_id"] == "sci_1"
    assert "Database non disponibile" in caplog.text


def test_cli_rejects_manual_db_sync_and_checks_storage_migration(rt_db, lessons, capsys):
    from rt.cli import main
    root, dirs = lessons
    main(["db", "check"])
    assert "Integrità database e media verificata" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        main(["db", "sync", "--lessons-root", root])
    capsys.readouterr()
    from rt.storage.migrate import migrate_storage
    assert not migrate_storage(root).errors
    main(["db", "check"])
    assert "Integrità database e media verificata" in capsys.readouterr().out


def test_full_mock_run_with_database_is_unchanged_and_in_sync(rt_db, tmp_path):
    """Run mock completo (sottoprocessi CLI) con il DB attivo: stessi file e output dei golden,
    e 'rt db check' pulito senza import manuali.

    Con il DB attivo la lezione nasce nel database (nessuna cartella): i file della lezione,
    letti da rt.storage.fs, sono identici ai golden; nell'output cambia solo la riga del
    setup, che nomina la lezione invece della cartella creata, e il riepilogo della build, che
    indica 'rt export' invece dei percorsi dei file."""
    work = tmp_path / "run"
    work.mkdir()
    actual = scenario_audio_full(str(work))
    expected = load_golden("audio_full")
    folder = f"<ROOT>/out/{AUDIO_LESSON_NAME}"
    expected["cli_first_run.txt"] = expected["cli_first_run.txt"].replace(
        f"✔ Cartella lezione: {folder}", f"✔ Lezione nel database: {AUDIO_LESSON_NAME}").replace(
        "✔ File finali generati con successo:\n"
        f"  - Rielaborato: {folder}/_state/rielaborato.md\n"
        f"  - Pre-elaborato: {folder}/_state/pre-elaborato.md\n"
        f"  - Errori concettuali: {folder}/Errori concettuali.md\n",
        "✔ File finali generati con successo (salvati nel database):\n"
        "  - Rielaborato: [2026-09-05] BIOCHIMICA - Lezione Accademica Rielaborata.md\n"
        "  - Errori concettuali: Errori concettuali.md\n"
        f"  Per scaricarli: rt export \"{AUDIO_LESSON_NAME}\" -o <cartella>\n")
    for rel in sorted(expected):
        assert actual[rel] == expected[rel], rel
    out_dir = str(work / "out")
    assert not os.path.exists(os.path.join(out_dir, AUDIO_LESSON_NAME))  # nessuna cartella di lavoro
    # L'import a file singolo converte il wav in m4a dove c'è ffmpeg (4.2.2b4) e lo tiene
    # com'è dove non c'è: in un caso o nell'altro nei media sta un file solo.
    from rt.core.media_tools import ffmpeg_path
    stored = "L1_demo_lecture.m4a" if ffmpeg_path() else "L1_demo_lecture.wav"
    assert os.listdir(fs.media_dir(rt_db)) == [stored]
    assert check_all(rt_db, out_dir) == []
    with session_scope(rt_db) as s:
        lesson = LessonRepository(s).get_by_path(os.path.join(out_dir, AUDIO_LESSON_NAME))
        assert lesson.workflow_state == "pronto_per_build"  # come info.yaml nel golden
        assert PhaseRunRepository(s).for_lesson(lesson)["build"].status == "VALID"
        assert DecisionRepository(s).active(lesson)


def test_relocate_moves_jobs_and_path_keyed_rows(rt_db, lessons):
    """rt build rinomina la cartella: job, istruzioni aggiuntive e documenti di stato seguono
    la lezione (prima GET /jobs?lesson_id= restituiva [] e il pannello non vedeva la fine)."""
    from rt.db.models import Job, Setting, StateDocument
    from rt.db.sync import relocate_lesson
    from rt.services.jobs import DbJobQueue
    from rt.services.prompt_settings import extra_keys
    root, dirs = lessons
    sync_all(rt_db, root)
    old = dirs[2]
    new = os.path.join(root, "[2026-09-03] ANATOMIA - Cuore rielaborato")
    with session_scope(rt_db) as s:
        s.add(Job(id="j1", type="build", state="running", lesson_path=old, active_lesson=old))
        s.add(Job(id="j2", type="build", state="succeeded", lesson_path=dirs[0]))
        s.add(Setting(key=extra_keys(old)[1], value="usa esempi"))
        s.add(StateDocument(key=os.path.join(old, "_state", "x.json"), payload={"a": 1}))
    os.rename(old, new)
    relocate_lesson(old, new)
    with session_scope(rt_db) as s:
        job = s.get(Job, "j1")
        assert (job.lesson_path, job.active_lesson) == (new, new)
        assert s.get(Job, "j2").lesson_path == dirs[0]
        assert s.get(Setting, extra_keys(new)[1]).value == "usa esempi"
        assert s.get(StateDocument, os.path.join(new, "_state", "x.json")).payload == {"a": 1}
        assert LessonRepository(s).get_by_path(new) is not None
    assert [j.id for j in DbJobQueue(rt_db).list(lesson_id=new)] == ["j1"]


def test_transient_ledger_read_error_aborts_mutation(rt_db, lessons, monkeypatch):
    from rt.pipeline import ledger

    root, dirs = lessons
    sync_all(rt_db, root)
    path = Path(get_ledger_path(dirs[0]))
    external = json.loads(path.read_bytes())
    external["decisions"][0]["decision"] = "rejected"
    path.write_text(json.dumps(external), encoding="utf-8")
    before = path.read_bytes()
    read = ledger.read_ledger_bytes
    failed = False

    def fail_once(directory):
        nonlocal failed
        if not failed:
            failed = True
            raise ledger.UnreadableLedger()
        return read(directory)

    monkeypatch.setattr(ledger, "read_ledger_bytes", fail_once)
    with pytest.raises(ledger.UnreadableLedger):
        ledger.revert_last_decision(dirs[0], "sci_000001")
    assert path.read_bytes() == before
    assert ledger.revert_last_decision(dirs[0], "sci_000001")
    assert json.loads(path.read_bytes())["decisions"][0]["decision"] == "rejected"
