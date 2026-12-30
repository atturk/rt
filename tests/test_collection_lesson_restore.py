import hashlib
import json
import os
import zipfile

import pytest
import yaml
from sqlalchemy import select

from rt.core.models import DecisionLedger, ReviewDecision
from rt.db.engine import get_database, reset_database_cache
from rt.db.models import CalendarEntryState, Lesson, LessonFile, Setting, StudyNote, StudyUnit
from rt.db.repositories import DecisionRepository
from rt.db.session import read_scope, session_scope
from rt.db.sync import sync_lesson
from rt.services import backup_service as bs
from rt.services.errors import Conflict
from rt.services.lesson_service import lessons_root
from rt.storage import fs


DAY = "2026-10-21"
LEDGER = "review_decisions.json"
SHARED = "audio-condiviso.m4a"


def _write(path, name, data):
    with fs.open(os.path.join(path, name), "wb") as stream:
        stream.write(data)


def _ledger(text):
    return DecisionLedger(decisions=[
        ReviewDecision(issue_id="sci_000001", decision="edited", resolved_text=text,
                       timestamp="2026-10-21T09:00:00"),
    ]).model_dump_json().encode()


def _lesson(db, name, teacher):
    path = fs.create_db_lesson(os.path.join(lessons_root(), name))
    _write(path, "info.yaml", yaml.safe_dump({
        "data": DAY, "materia": "BIOLOGIA", "docente": teacher, "ora": "09:00", "titolo": name,
    }).encode())
    _write(path, LEDGER, _ledger(f"Decisione di {teacher}"))
    _write(path, "trascritto grezzo.md", b"Trascritto originale")
    with session_scope(db) as session:
        lesson_id = sync_lesson(session, path).id
        session.add_all([
            LessonFile(lesson_id=lesson_id, name="audio.m4a", media_path=SHARED, size=5,
                       sha256=hashlib.sha256(b"audio").hexdigest()),
            CalendarEntryState(date=DAY, entry_key=teacher, lesson_id=lesson_id, manual_link=True,
                               note=f"Calendario di {teacher}"),
            StudyNote(lesson_id=lesson_id, unit_id="u1", kind="chat", anchor={}, request="Appunto del backup"),
            StudyUnit(lesson_id=lesson_id, unit_id="u1", status="appreso"),
        ])
    return lesson_id, path


@pytest.fixture
def library(tmp_path, monkeypatch):
    data = tmp_path / "dati"
    monkeypatch.setenv("RT_DATA_DIR", str(data))
    monkeypatch.setenv("RT_DATABASE_URL", f"sqlite:///{data / 'rt.db'}")
    monkeypatch.chdir(tmp_path)
    reset_database_cache()
    db = get_database(create=True)
    (data / "media").mkdir()
    (data / "media" / SHARED).write_bytes(b"audio")
    (data / "config").mkdir()
    config = data / "config" / "general.yaml"
    config.write_text("# Configurazione della raccolta\n")
    (data / "archivio").mkdir()
    (data / "archivio" / "dispensa.pdf").write_bytes(b"archivio della raccolta")
    selected, target = _lesson(db, "Cellula", "Rossi")
    other, other_path = _lesson(db, "Genetica", "Bianchi")
    _write(other_path, "slide.pdf", b"Slide di Bianchi")
    collection = bs.export_collection(str(tmp_path / "raccolta.rtdb"), say=lambda _: None)
    config.write_text("# Configurazione locale\n")
    (data / "archivio" / "dispensa.pdf").write_bytes(b"archivio locale")
    _write(target, LEDGER, _ledger("Decisione locale"))
    _write(target, "trascritto grezzo.md", b"Trascritto locale")
    _write(other_path, LEDGER, _ledger("Decisione recente dell'altra lezione"))
    with session_scope(db) as session:
        sync_lesson(session, target)
        sync_lesson(session, other_path)
        session.get(StudyUnit, (selected, "u1")).status = "da-imparare"
        session.scalar(select(StudyNote).where(StudyNote.lesson_id == other)).request = "Appunto recente"
        session.scalar(select(CalendarEntryState).where(CalendarEntryState.lesson_id == selected)).note = "Nota locale"
        session.add(Setting(key="impostazione-locale", value={"valore": "attuale"}))
    yield db, data, collection, selected, target, other, other_path
    reset_database_cache()


def _snapshot(db, data, selected=None):
    from rt.db.models import Base

    tables = {}
    with db.engine.connect() as conn:
        for table in Base.metadata.sorted_tables:
            query = select(table).order_by(*table.primary_key.columns)
            if selected is not None:
                if table.name == "lessons":
                    query = query.where(table.c.id != selected)
                elif table.name != "calendar_entry_states" and "lesson_id" in table.c:
                    query = query.where(table.c.lesson_id.is_distinct_from(selected))
            tables[table.name] = conn.execute(query).all()
    files = {path.relative_to(data): path.read_bytes() for path in data.rglob("*")
             if path.is_file() and path.name not in {"rt.db", "rt.db-shm", "rt.db-wal"}
             and path.parent.name != "locks"}
    return tables, files


def test_preview_and_replace_preserve_all_unrelated_rows_and_shared_media(library):
    db, data, collection, selected, target, other, _ = library
    before = _snapshot(db, data)
    listing = bs.list_collection_lessons(collection)
    assert [row["id"] for row in listing] == [selected, other]
    preview = bs.preview_collection_lesson(collection, selected)
    assert preview["lezione"]["id"] == selected
    assert preview["esclusi"]["altre_lezioni"] == 1
    assert preview["esclusi"]["collegamenti_calendario"] == 1
    assert preview["esclusi"]["elementi_archivio"] == 1
    assert [match["id"] for match in preview["conflitti"]] == [selected]
    assert preview["conflitti"][0]["sostituibile"]
    assert _snapshot(db, data) == before

    with pytest.raises(Conflict):
        bs.restore_collection_lesson(collection, selected, replace_id=other)
    assert _snapshot(db, data) == before

    before_tables, before_files = _snapshot(db, data, selected)
    assert bs.restore_collection_lesson(collection, selected, replace_id=selected) == selected
    after_tables, after_files = _snapshot(db, data, selected)
    assert after_tables == before_tables
    assert {name: after_files[name] for name in before_files} == before_files
    assert after_files[next(name for name in after_files.keys() - before_files.keys()
                            if name.name.endswith("audio.m4a"))] == b"audio"
    [safety_copy] = (data / "backups").glob("prima-del-ripristino-lezione-*.rt")
    with zipfile.ZipFile(safety_copy) as archive:
        assert archive.read(f"Cellula/{LEDGER}") == _ledger("Decisione locale")
        assert archive.read("Cellula/trascritto grezzo.md") == b"Trascritto locale"
    with fs.open(os.path.join(target, LEDGER), "rb") as stream:
        assert stream.read() == _ledger("Decisione di Rossi")
    with fs.open(os.path.join(target, "trascritto grezzo.md"), "rb") as stream:
        assert stream.read() == b"Trascritto originale"
    with read_scope(db) as session:
        assert session.get(StudyUnit, (selected, "u1")).status == "appreso"
        decisions = DecisionRepository(session).active(session.get(Lesson, selected))
        assert [row.resolved_text for row in decisions] == ["Decisione di Rossi"]


def test_cli_selective_import_requires_explicit_confirmation(library, capsys):
    from rt.cli import main

    db, data, collection, selected, _, other, _ = library
    before = _snapshot(db, data)
    main(["import", collection, "--list-lessons", "--json"])
    assert [row["id"] for row in json.loads(capsys.readouterr().out)["lezioni"]] == [selected, other]
    main(["import", collection, "--lesson", str(selected), "--json"])
    assert json.loads(capsys.readouterr().out)["lezione"]["id"] == selected
    assert _snapshot(db, data) == before
    main(["import", collection, "--lesson", str(selected), "--replace-local", str(selected), "--yes", "--json"])
    assert json.loads(capsys.readouterr().out)["lesson_id"] == selected


def test_restore_missing_lesson_does_not_import_calendar_or_unselected_media(library):
    db, data, collection, selected, _, _, _ = library
    from sqlalchemy import delete

    with session_scope(db) as session:
        session.execute(delete(Lesson).where(Lesson.id == selected))
    fs.reset_cache()
    with read_scope(db) as session:
        assert not session.scalars(select(StudyNote).where(StudyNote.lesson_id == selected)).all()
    before_tables, before_files = _snapshot(db, data)
    restored = bs.restore_collection_lesson(collection, selected)
    after_tables, after_files = _snapshot(db, data, restored)
    assert after_tables == before_tables
    assert {name: after_files[name] for name in before_files} == before_files
    with read_scope(db) as session:
        assert session.get(Lesson, restored).docente == "Rossi"


def test_restore_rolls_back_local_lesson_and_media_on_sync_failure(library, monkeypatch):
    from rt.db import sync

    db, data, collection, selected, _, _, _ = library
    before = _snapshot(db, data)

    def fail(*args, **kwargs):
        raise RuntimeError("Sincronizzazione interrotta")

    monkeypatch.setattr(sync, "sync_lesson", fail)
    with pytest.raises(RuntimeError, match="Sincronizzazione interrotta"):
        bs.restore_collection_lesson(collection, selected, replace_id=selected)
    assert _snapshot(db, data) == before


def test_corrupt_selected_media_leaves_destination_untouched(library, tmp_path):
    db, data, collection, selected, _, _, _ = library
    corrupted = tmp_path / "corrotta.rtdb"
    sha = hashlib.sha256(b"audio").hexdigest()
    with zipfile.ZipFile(collection) as incoming, zipfile.ZipFile(corrupted, "w") as outgoing:
        for name in incoming.namelist():
            outgoing.writestr(name, b"xxxxx" if name.endswith(sha) else incoming.read(name))
    before = _snapshot(db, data)
    with pytest.raises(bs.BackupError, match="Contenuto"):
        bs.restore_collection_lesson(str(corrupted), selected, replace_id=selected)
    assert _snapshot(db, data) == before


def test_reading_an_old_collection_preserves_unmigrated_local_config(library, tmp_path):
    import sqlite3
    from contextlib import closing

    db, data, collection, selected, _, _, _ = library
    old_db = tmp_path / "vecchio.db"
    old_collection = tmp_path / "precedente.rtdb"
    with zipfile.ZipFile(collection) as incoming:
        db_name = next(name for name in incoming.namelist() if name.endswith("/rt.db"))
        old_db.write_bytes(incoming.read(db_name))
        with closing(sqlite3.connect(old_db)) as conn, conn:
            conn.execute("ALTER TABLE lessons DROP COLUMN docente")
            conn.execute("ALTER TABLE lessons DROP COLUMN is_sample")
            conn.execute("DROP TABLE calendar_entry_states")
            conn.execute("DROP TABLE study_units")
            conn.execute("UPDATE lessons SET path = ? WHERE id = ?", (r"C:\lezioni\Cellula", selected))
            conn.execute("UPDATE alembic_version SET version_num = '0012'")
            content = b'{"u1": {"caso": "esplicito"}}'
            conn.execute("INSERT INTO lesson_files (lesson_id, name, content, size, sha256, mtime) "
                         "VALUES (?, 'section_labels.json', ?, ?, ?, 0)",
                         (selected, content, len(content), hashlib.sha256(content).hexdigest()))
        with zipfile.ZipFile(old_collection, "w") as outgoing:
            for name in incoming.namelist():
                outgoing.writestr(name, old_db.read_bytes() if name == db_name else incoming.read(name))

    config = data / "config" / "general.yaml"
    local_config = b"classifier:\n  jobs:\n    images:\n      threshold: 0.8\n"
    config.write_bytes(local_config)
    before = _snapshot(db, data)
    preview = bs.preview_collection_lesson(str(old_collection), selected)
    assert preview["esclusi"]["collegamenti_calendario"] == 0
    assert _snapshot(db, data) == before
    assert bs.restore_collection_lesson(str(old_collection), selected, replace_id=selected) == selected
    assert config.read_bytes() == local_config
    with read_scope(db) as session:
        assert session.get(StudyUnit, (selected, "u1")).status == "da-imparare"


def test_preview_does_not_purge_a_local_folder_row_with_the_same_path(library):
    db, data, collection, selected, _, _, _ = library
    with session_scope(db) as session:
        row = session.get(Lesson, selected)
        row.storage = "folder"
        row.materia = "ANATOMIA"
        row.docente = "Verdi"
    before = _snapshot(db, data)
    [conflict] = bs.preview_collection_lesson(collection, selected)["conflitti"]
    assert conflict["id"] == selected and not conflict["sostituibile"]
    with pytest.raises(Conflict):
        bs.restore_collection_lesson(collection, selected, replace_id=selected)
    assert _snapshot(db, data) == before


def test_restore_ignores_a_missing_media_object_of_another_lesson(library, tmp_path):
    db, data, collection, selected, _, _, _ = library
    incomplete = tmp_path / "incompleta.rtdb"
    excluded = hashlib.sha256(b"Slide di Bianchi").hexdigest()
    with zipfile.ZipFile(collection) as incoming, zipfile.ZipFile(incomplete, "w") as outgoing:
        for name in incoming.namelist():
            if not name.endswith(excluded):
                outgoing.writestr(name, incoming.read(name))
    before_tables, before_files = _snapshot(db, data, selected)
    assert bs.restore_collection_lesson(str(incomplete), selected, replace_id=selected) == selected
    tables, files = _snapshot(db, data, selected)
    assert tables == before_tables
    assert {name: files[name] for name in before_files} == before_files


def test_restore_rechecks_whether_the_lesson_is_being_edited(library):
    from rt.services.document_edit_lease import acquire

    db, data, collection, selected, _, _, _ = library
    assert bs.preview_collection_lesson(collection, selected)["conflitti"][0]["sostituibile"]
    acquire(selected)
    before = _snapshot(db, data)
    with pytest.raises(Conflict, match="Controlla l’anteprima"):
        bs.restore_collection_lesson(collection, selected, replace_id=selected)
    assert _snapshot(db, data) == before


def test_preview_does_not_upgrade_the_destination_database(library):
    from sqlalchemy import text

    db, data, collection, selected, _, _, _ = library
    with db.engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num = '0023'"))
    reset_database_cache()
    before = _snapshot(db, data)
    with pytest.raises(Conflict, match="database SQLite aggiornato"):
        bs.preview_collection_lesson(collection, selected)
    with read_scope(db) as session:
        assert session.scalar(text("SELECT version_num FROM alembic_version")) == "0023"
    assert _snapshot(db, data) == before


def test_restore_reindexes_costs_from_restored_log(library, tmp_path):
    from rt.db.llm_calls import load_entries
    from rt.llm.client import _append_debug_log

    _, _, _, selected, target, _, _ = library
    _append_debug_log(target, {"job": "review", "estimated_cost": 0.1})
    source = bs.export_collection(str(tmp_path / "costi.rtdb"), say=lambda _: None)
    _append_debug_log(target, {"job": "rewrite", "estimated_cost": 0.3})
    bs.restore_collection_lesson(source, selected, replace_id=selected)
    assert [entry["estimated_cost"] for entry in load_entries(target)] == [0.1]


def test_restore_rejects_corrupt_raw_text_before_replacement(library, tmp_path):
    import sqlite3
    from contextlib import closing

    db, data, collection, selected, _, _, _ = library
    corrupt = tmp_path / "testo-corrotto.rtdb"
    path = tmp_path / "testo.db"
    with zipfile.ZipFile(collection) as incoming, zipfile.ZipFile(corrupt, "w") as outgoing:
        for name in incoming.namelist():
            content = incoming.read(name)
            if name.endswith("/rt.db"):
                path.write_bytes(content)
                with closing(sqlite3.connect(path)) as conn, conn:
                    conn.execute("UPDATE lesson_files SET content = ? WHERE lesson_id = ? AND name = ?",
                                 (b"Trascritto alterato", selected, "trascritto grezzo.md"))
                content = path.read_bytes()
            outgoing.writestr(name, content)
    before = _snapshot(db, data)
    with pytest.raises(bs.BackupError, match="trascritto grezzo"):
        bs.restore_collection_lesson(str(corrupt), selected, replace_id=selected)
    assert _snapshot(db, data) == before


def test_restore_rechecks_changes_during_safety_copy(library, monkeypatch):
    from rt.db.session import in_session
    from rt.services import lesson_import_service

    db, data, collection, selected, target, _, _ = library
    save = lesson_import_service._save_local_lesson

    def change_after_snapshot(*args, **kwargs):
        assert not in_session(db), "La copia di sicurezza blocca gli altri scrittori SQLite"
        archive = save(*args, **kwargs)
        _write(target, LEDGER, _ledger("Nuova decisione"))
        return archive

    monkeypatch.setattr(lesson_import_service, "_save_local_lesson", change_after_snapshot)
    with pytest.raises(Conflict):
        bs.restore_collection_lesson(collection, selected, replace_id=selected)
    with fs.open(os.path.join(target, LEDGER), "rb") as stream:
        assert stream.read() == _ledger("Nuova decisione")
    assert not list((data / "backups").glob("prima-del-ripristino-lezione-*.rt"))


def test_replacement_serializes_with_decisions_and_daily_review(library, monkeypatch):
    from rt.db import sync
    from rt.pipeline.recall import get_recall_bank_lock_path

    _, _, collection, selected, target, _, _ = library
    lock_paths = [fs.lock_path(os.path.join(target, ".rt.lock")), fs.lock_path(get_recall_bank_lock_path(target))]
    original = sync.sync_lesson

    def check_locks(*args, **kwargs):
        assert all(os.path.isfile(path) for path in lock_paths)
        return original(*args, **kwargs)

    monkeypatch.setattr(sync, "sync_lesson", check_locks)
    bs.restore_collection_lesson(collection, selected, replace_id=selected)
    assert not any(os.path.exists(path) for path in lock_paths)
