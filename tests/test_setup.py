"""
Unit e integration test per 'rt setup' e la corretta comparsa progressiva degli artefatti.
Verifica che il setup crei ESCLUSIVAMENTE i file sorgente e non artefatti di revisione/elaborazione.
"""

import os
import json
import subprocess
import sys
import pytest
from rt.pipeline.prepare import run_prepare
from rt.pipeline.outline import run_outline
from rt.pipeline.rewrite import run_rewrite
from rt.pipeline.review import run_review
from rt.pipeline.build import run_build
from rt.core.lesson_paths import lesson_path


@pytest.fixture(autouse=True)
def _macparakeet_impl(monkeypatch):
    """Questi test provano la pipeline di macparakeet: su Linux/Windows «local» risolverebbe a ONNX."""
    monkeypatch.setenv("RT_FORCE_STT_IMPL", "macparakeet")


def test_rt_setup_clean_initialization(tmp_path):
    dest_dir = str(tmp_path)
    
    # 1. Creiamo un file audio fittizio
    audio_file = os.path.join(dest_dir, "test_audio.m4a")
    with open(audio_file, "wb") as f:
        f.write(b"fake audio stream content")
        
    # 2. Eseguiamo 'rt setup' via subprocess con --skip-transcribe
    cmd = [
        sys.executable,
        "bin/rt",
        "setup",
        audio_file,
        "-d", "2026-09-05",
        "-m", "IMMUNOLOGIA",
        "-o", dest_dir,
        "--skip-transcribe"
    ]
    # Il sottoprocesso non eredita il DEFAULT_DATA_DIR sostituito dalla fixture:
    # usa un archivio temporaneo anche nella CLI, senza scrivere in ~/.rt.
    env = dict(os.environ, RT_DATA_DIR=os.path.join(dest_dir, 'data'))
    res = subprocess.run(cmd, capture_output=True, text=True, env=env)
    assert res.returncode == 0, f"'rt setup' fallito: {res.stderr}"
    
    folder_name = "[2026-09-05] IMMUNOLOGIA"
    lecture_dir = os.path.join(dest_dir, folder_name)
    assert os.path.isdir(lecture_dir)
    
    # Per il test inseriamo anche trascritto grezzo.json (come prodotto da macparakeet-cli: sempre
    # scritto alla radice da 'rt setup' stesso, non passa da lesson_path())
    json_path = os.path.join(lecture_dir, "trascritto grezzo.json")
    raw_mw_json = {
        "segments": [
            {"id": "s1", "start": 0, "end": 10000, "text": "Introduzione alla risposta innata."},
            {"id": "s2", "start": 10000, "end": 25000, "text": "Le vie di attivazione del complemento."}
        ]
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(raw_mw_json, f)
        
    # --- VERIFICA RIGOROSA DELLO STATO DOPO RT_SETUP ---
    # FILE CHE DEVONO ESSERE PRESENTI
    assert os.path.isfile(lesson_path(lecture_dir,"info.yaml")), "info.yaml deve essere presente"
    assert os.path.isfile(lesson_path(lecture_dir,"trascritto grezzo.md")), "trascritto grezzo.md deve essere presente"
    assert os.path.isfile(lesson_path(lecture_dir,"trascritto grezzo.json")), "trascritto grezzo.json deve essere presente"
    assert os.path.isfile(lesson_path(lecture_dir,"test_audio.m4a")), "L'audio deve essere presente nella cartella"
    
    # FILE CHE DEVONO ESSERE TASSATIVAMENTE ASSENTI DOPO SETUP
    forbidden_after_setup = [
        "Errori concettuali.md",
        "Revisioni ASR.md",
        "pre-elaborato.md",
        "rielaborato.md",
        "segments.json",
        "outline.json",
        "draft.json",
        "manifest.json",
        "asr_issues.json",
        "science_issues.json",
        "review_decisions.json"
    ]
    for filename in forbidden_after_setup:
        assert not os.path.exists(lesson_path(lecture_dir,filename)), f"{filename} NON deve essere presente dopo rt_setup!"
        
    # --- PASSO 2: RT PREPARE ---
    prep_res = run_prepare(lecture_dir)
    assert prep_res["status"] == "prepared"
    assert os.path.isfile(lesson_path(lecture_dir,"segments.json")), "segments.json deve essere creato solo da prepare"
    assert os.path.isfile(lesson_path(lecture_dir,"transcript_normalized.md"))
    assert os.path.isfile(lesson_path(lecture_dir,"manifest.json"))
    
    # Ancora assenti
    for filename in ["Errori concettuali.md", "Revisioni ASR.md", "pre-elaborato.md", "rielaborato.md", "outline.json", "draft.json"]:
        assert not os.path.exists(lesson_path(lecture_dir,filename)), f"{filename} non deve esistere dopo prepare!"
        
    # --- PASSO 3: RT OUTLINE ---
    out_res = run_outline(lecture_dir, force_mock=True)
    assert out_res["status"] == "outline_validated"
    assert os.path.isfile(lesson_path(lecture_dir,"outline.json")), "outline.json creato da outline"
    
    # Ancora assenti i file finali
    for filename in ["Errori concettuali.md", "Revisioni ASR.md", "pre-elaborato.md", "rielaborato.md", "draft.json"]:
        assert not os.path.exists(lesson_path(lecture_dir,filename)), f"{filename} non deve esistere dopo outline!"
        
    # --- PASSO 4: RT REWRITE ---
    rew_res = run_rewrite(lecture_dir, force_mock=True)
    assert rew_res["status"] == "draft_validated"
    assert os.path.isfile(lesson_path(lecture_dir,"draft.json")), "draft.json creato da rewrite"
    for filename in ["Errori concettuali.md", "Revisioni ASR.md", "pre-elaborato.md", "rielaborato.md"]:
        assert not os.path.exists(lesson_path(lecture_dir,filename)), f"{filename} non deve esistere dopo rewrite!"
        
    # --- PASSO 5: REVIEW ---
    run_review(lecture_dir, force_mock=True)
    assert os.path.isfile(lesson_path(lecture_dir, "science_issues.json"))
    
    # I file Markdown finali sono ANCORA assenti prima del build
    for filename in ["Errori concettuali.md", "pre-elaborato.md", "rielaborato.md"]:
        assert not os.path.exists(lesson_path(lecture_dir, filename)), f"{filename} deve comparire SOLO con rt build!"
        
    # --- PASSO 6: RT BUILD ---
    bld_res = run_build(lecture_dir, rename_folder=False)
    assert bld_res["status"] == "completed"
    
    # ORA e solo ora i file Markdown finali devono esistere
    assert os.path.isfile(lesson_path(lecture_dir, "pre-elaborato.md"))
    assert os.path.isfile(lesson_path(lecture_dir, "rielaborato.md"))
    assert os.path.isfile(lesson_path(lecture_dir, "Errori concettuali.md"))
    assert not os.path.exists(lesson_path(lecture_dir, "Problemi scientifici.md"))


def test_macparakeet_failure_hard_fails(tmp_path):
    """
    Verifica che un fallimento irreversibile di macparakeet-cli provochi l'arresto immediato (hard-fail)
    sollevando SetupError, senza contrassegnare la lezione come completata o funzionante.
    """
    from unittest.mock import patch
    from rt.pipeline.setup import run_setup, SetupError

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_audio.wav")
    with open(audio_file, "wb") as f:
        f.write(b"RIFF audio fake")

    # Mock per simulare fallimento macparakeet-cli
    failed_proc = subprocess.CompletedProcess(
        args=["macparakeet-cli", "transcribe"],
        returncode=1,
        stdout="",
        stderr="Error: Model weights corrupted or macparakeet crash"
    )

    with patch("shutil.which", return_value="/usr/local/bin/macparakeet-cli"):
        with patch("rt.pipeline.setup._run_transcribe_with_spinner", return_value=failed_proc):
            with pytest.raises(SetupError, match="Trascrizione macparakeet-cli JSON fallita"):
                run_setup(
                    audio=audio_file,
                    date="2026-09-05",
                    materia="PATOLOGIA",
                    dest_dir=dest_dir,
                    interactive=False
                )


def test_run_setup_on_progress_callback(tmp_path):
    """
    Verifica che la callback on_progress riceva i messaggi corretti nell'ordine atteso
    sia con mock_asr che con trascrizione reale.
    """
    from unittest.mock import patch
    from rt.pipeline.setup import run_setup

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_audio.wav")
    with open(audio_file, "wb") as f:
        f.write(b"RIFF audio fake")

    # 1. Con mock_asr=True: riceve SOLO la notifica di creazione cartella
    messages_mock = []
    run_setup(
        audio=audio_file,
        date="2026-09-05",
        materia="FARMACOLOGIA",
        dest_dir=dest_dir,
        mock_asr=True,
        interactive=False,
        on_progress=messages_mock.append
    )
    assert len(messages_mock) == 1
    assert "✔ Cartella lezione:" in messages_mock[0]
    assert "FARMACOLOGIA" in messages_mock[0]

    # 2. Con trascrizione reale (mockando _run_transcribe_with_spinner per simulare successo e scrittura file):
    messages_real = []

    def fake_transcribe_run(cmd, label):
        payload = json.dumps({"transcriptSegments": [{"id": "s1", "startMs": 0, "endMs": 1000, "text": "Test"}], "rawTranscript": "Test"})
        if "--output-dir" in cmd:
            out_idx = cmd.index("--output-dir") + 1
            out_dir = cmd[out_idx]
            os.makedirs(out_dir, exist_ok=True)
            with open(os.path.join(out_dir, "fake_output.json"), "w", encoding="utf-8") as f:
                f.write(payload)
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    with patch("shutil.which", return_value="/usr/local/bin/macparakeet-cli"):
        with patch("rt.pipeline.setup._run_transcribe_with_spinner", side_effect=fake_transcribe_run):
            run_setup(
                audio=audio_file,
                date="2026-09-06",
                materia="ANATOMIA",
                dest_dir=dest_dir,
                interactive=False,
                on_progress=messages_real.append
            )

    assert len(messages_real) == 1
    assert "✔ Cartella lezione:" in messages_real[0]
    assert "ANATOMIA" in messages_real[0]


def test_run_transcribe_with_spinner_polling():
    """
    Verifica che _run_transcribe_with_spinner esegua correttamente subprocess.Popen e ritorni CompletedProcess.
    """
    from unittest.mock import patch, MagicMock
    from rt.pipeline.setup import _run_transcribe_with_spinner

    mock_proc = MagicMock()
    mock_proc.poll.side_effect = [None, 0, 0]
    mock_proc.stdout.readline.side_effect = ["Transcribing... 50%\n", "", ""]
    mock_proc.returncode = 0

    with patch("subprocess.Popen", return_value=mock_proc):
        res = _run_transcribe_with_spinner(["echo", "hello"], "Test label")

    assert res.returncode == 0
    assert res.args == ["echo", "hello"]


def test_macparakeet_single_run_per_audio(tmp_path):
    """
    Verifica che macparakeet-cli (_run_transcribe_with_spinner) venga chiamato esattamente UNA volta
    per file audio (solo export JSON, senza export Markdown duplicato).
    """
    from unittest.mock import patch, MagicMock
    from rt.pipeline.setup import run_setup

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_single_call.wav")
    with open(audio_file, "wb") as f:
        f.write(b"RIFF audio fake")

    calls = []

    def fake_transcribe_run(cmd, label):
        calls.append(cmd)
        payload = json.dumps({"transcriptSegments": [{"id": "s1", "startMs": 0, "endMs": 1000, "text": "Test"}], "rawTranscript": "Test"})
        if "--output-dir" in cmd:
            out_idx = cmd.index("--output-dir") + 1
            out_dir = cmd[out_idx]
            os.makedirs(out_dir, exist_ok=True)
            with open(os.path.join(out_dir, "fake_output.json"), "w", encoding="utf-8") as f:
                f.write(payload)
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    with patch("shutil.which", return_value="/usr/local/bin/macparakeet-cli"):
        with patch("rt.pipeline.setup._run_transcribe_with_spinner", side_effect=fake_transcribe_run) as mock_mw:
            res = run_setup(
                audio=audio_file,
                date="2026-09-07",
                materia="FISIOLOGIA",
                dest_dir=dest_dir,
                interactive=False
            )

    assert res["status"] == "setup_completato"
    assert len(calls) == 1
    assert "--format" in calls[0]
    fmt_idx = calls[0].index("--format") + 1
    assert calls[0][fmt_idx] == "json"
    # Il file markdown finale deve comunque esistere ed essere generato da all_segments_combined
    raw_md_path = os.path.join(res["lesson_dir"], "trascritto grezzo.md")
    assert os.path.isfile(raw_md_path)


def test_setup_optional_argomenti_empty(tmp_path):
    """Verifica che senza argomenti la cartella non abbia trattino finale e info.yaml abbia stringa vuota."""
    from rt.pipeline.setup import run_setup
    from rt.core.state import read_info_yaml

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_empty_args.wav")
    with open(audio_file, "wb") as f:
        f.write(b"fake wav")

    res = run_setup(
        audio=audio_file,
        date="2026-09-07",
        materia="NEUROLOGIA",
        dest_dir=dest_dir,
        skip_transcribe=True,
        interactive=False
    )
    lesson_dir = res["lesson_dir"]
    folder_name = os.path.basename(lesson_dir)
    assert folder_name == "[2026-09-07] NEUROLOGIA"
    assert not folder_name.endswith(" - ")

    info = read_info_yaml(os.path.join(lesson_dir, "info.yaml"))
    assert info.get("argomenti") == ""
    assert info.get("materia") == "NEUROLOGIA"


def test_setup_name_has_time_or_number(tmp_path):
    """Il nome è data, materia e ora; senza ora la seconda lezione del giorno prende "(2)"."""
    from rt.pipeline.setup import run_setup, SetupError
    from rt.core.state import read_info_yaml

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_provided_args.wav")
    with open(audio_file, "wb") as f:
        f.write(b"fake wav")
    kwargs = dict(audio=audio_file, date="2026-09-07", materia="NEUROLOGIA", dest_dir=dest_dir,
                  skip_transcribe=True, interactive=False)

    with_time = run_setup(**kwargs, ora="09:30")["lesson_dir"]
    assert os.path.basename(with_time) == "[2026-09-07] NEUROLOGIA - ore 09.30"
    assert read_info_yaml(os.path.join(with_time, "info.yaml")).get("ora") == "09:30"
    with pytest.raises(SetupError, match="già inizializzata"):
        run_setup(**kwargs, ora="09:30")

    first = run_setup(**kwargs)["lesson_dir"]
    second = run_setup(**kwargs)["lesson_dir"]
    assert os.path.basename(first) == "[2026-09-07] NEUROLOGIA"
    assert os.path.basename(second) == "[2026-09-07] NEUROLOGIA (2)"
    assert read_info_yaml(os.path.join(second, "info.yaml")).get("cartella") == "[2026-09-07] NEUROLOGIA (2)"


def test_outline_prompt_and_manifest_with_empty_argomenti(tmp_path):
    """Verifica prompt LLM di outline e validazione manifest con topics=None."""
    from rt.llm.prompts import build_outline_user_prompt
    from rt.core.manifest import init_or_update_manifest
    from rt.core.models import Manifest

    # 1. Prompt con topics=None
    prompt_empty = build_outline_user_prompt("2026-09-07", "NEUROLOGIA", None, "[1] 00:00 - 01:00: Intro")
    first_line_empty = prompt_empty.strip().splitlines()[0]
    assert first_line_empty == "Lezione: [2026-09-07] NEUROLOGIA"
    assert " - " not in first_line_empty

    # 2. Prompt con topics stringa reale
    prompt_topics = build_outline_user_prompt("2026-09-07", "NEUROLOGIA", "Sinapsi", "[1] 00:00 - 01:00: Intro")
    first_line_topics = prompt_topics.strip().splitlines()[0]
    assert first_line_topics == "Lezione: [2026-09-07] NEUROLOGIA - Sinapsi"

    # 3. Manifest creation con topics=None non solleva ValidationError
    lesson_dir = str(tmp_path / "[2026-09-07] NEUROLOGIA")
    os.makedirs(lesson_dir, exist_ok=True)
    manifest = init_or_update_manifest(
        lesson_dir=lesson_dir,
        lesson_id="test_lesson",
        date="2026-09-07",
        subject="NEUROLOGIA",
        topics=None,
        current_state="preparato"
    )
    assert isinstance(manifest, Manifest)
    assert manifest.topics is None


def test_full_pipeline_with_empty_argomenti_e2e_mock(tmp_path):
    """Verifica che l'intera pipeline funzioni correttamente da capo a fondo senza argomenti."""
    from rt.pipeline.setup import run_setup
    from rt.pipeline.prepare import run_prepare
    from rt.pipeline.outline import run_outline
    from rt.pipeline.rewrite import run_rewrite
    from rt.pipeline.review import run_review
    from rt.pipeline.build import run_build

    dest_dir = str(tmp_path)
    audio_file = os.path.join(dest_dir, "test_e2e.wav")
    with open(audio_file, "wb") as f:
        f.write(b"fake wav e2e")

    setup_res = run_setup(
        audio=audio_file,
        date="2026-09-07",
        materia="FISIOLOGIA",
        dest_dir=dest_dir,
        mock_asr=True,
        interactive=False
    )
    lesson_dir = setup_res["lesson_dir"]
    assert os.path.basename(lesson_dir) == "[2026-09-07] FISIOLOGIA"

    # Prepare
    prep_res = run_prepare(lesson_dir)
    assert prep_res["status"] == "prepared"

    # Outline
    out_res = run_outline(lesson_dir, force_mock=True)
    assert out_res["status"] == "outline_validated"

    # Rewrite
    rew_res = run_rewrite(lesson_dir, force_mock=True)
    assert rew_res["status"] == "draft_validated"

    # Review
    rev_res = run_review(lesson_dir, force_mock=True)
    assert rev_res["status"] == "review_completed"

    # Build
    bld_res = run_build(lesson_dir)
    assert bld_res["status"] == "completed"
    assert os.path.isfile(lesson_path(lesson_dir, "rielaborato.md"))




@pytest.mark.parametrize("mode", ["real", "mock", "skip"])
@pytest.mark.parametrize("storage", ["folders", "database"])
def test_setup_metadata_available_before_transcription(tmp_path, monkeypatch, request, mode, storage):
    """Metadati e callback esistono prima di qualunque ramo della trascrizione."""
    from rt.pipeline import setup
    from rt.storage import fs
    import yaml

    if storage == "database":
        request.getfixturevalue("rt_db")
    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio")
    created = []

    def on_created(lesson_dir):
        with fs.open(os.path.join(lesson_dir, "info.yaml"), encoding="utf-8") as f:
            info = yaml.safe_load(f)
        assert info["data"] == "2026-10-05"
        assert info["materia"] == "BIOCHIMICA"
        assert info["ora"] == "09:30"
        assert info["docente"] == "Rossi"
        assert info["argomenti"] == ""
        assert info["cartella"] == "[2026-10-05] BIOCHIMICA - ore 09.30"
        assert info["creato_il"]
        assert info["fase_corrente"] == "metadata_only"
        assert info["stato"] == "in_attesa_di_trascrizione"
        assert not fs.isfile(os.path.join(lesson_dir, "trascritto grezzo.md"))
        created.append(lesson_dir)

    def transcribe(cmd, label):
        assert len(created) == 1
        out = os.path.join(cmd[cmd.index("--output-dir") + 1], "asr.json")
        with fs.open(out, "w", encoding="utf-8") as f:
            json.dump({"segments": [{"start": 0, "end": 1000, "text": "Test"}]}, f)
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(setup, "find_macparakeet_binary", lambda: "macparakeet-cli")
    monkeypatch.setattr(setup, "_run_transcribe_with_spinner", transcribe)
    result = setup.run_setup(str(audio), date="2026-10-05", materia="Biochimica",
                             ora="09:30", docente="Rossi",
                             dest_dir=str(tmp_path / "lessons"), interactive=False,
                             mock_asr=mode == "mock", skip_transcribe=mode == "skip",
                             on_lesson_created=on_created)
    assert created == [result["lesson_dir"]]


@pytest.mark.parametrize("storage", ["folders", "database"])
def test_setup_resume_interrupted_import(tmp_path, request, storage):
    from rt.pipeline.setup import run_setup

    if storage == "database":
        request.getfixturevalue("rt_db")
    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio")
    kwargs = dict(audio=str(audio), date="2026-10-05", materia="BIOCHIMICA",
                  dest_dir=str(tmp_path / "lessons"), interactive=False, mock_asr=True)

    def interrupted(lesson_dir):
        raise RuntimeError("Import interrotto")

    with pytest.raises(RuntimeError, match="Import interrotto"):
        run_setup(**kwargs, on_lesson_created=interrupted)
    resumed = run_setup(**kwargs)
    assert resumed["status"] == "setup_completato"
    assert os.path.basename(resumed["lesson_dir"]) == "[2026-10-05] BIOCHIMICA"
    # Senza ora la stessa materia nello stesso giorno è un'altra lezione.
    assert os.path.basename(run_setup(**kwargs)["lesson_dir"]) == "[2026-10-05] BIOCHIMICA (2)"


@pytest.mark.parametrize("artifact", ["trascritto grezzo.json", "trascritto grezzo.md",
                                      "review_decisions.json", "draft.json", "rielaborato.md"])
def test_provisional_info_does_not_bypass_existing_work(tmp_path, artifact):
    from rt.pipeline.setup import run_setup, SetupError

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio")
    lesson = tmp_path / "[2026-10-05] BIOCHIMICA"
    lesson.mkdir()
    (lesson / "info.yaml").write_text("stato: in_attesa_di_trascrizione\n")
    (lesson / artifact).write_text("{}")
    # Con l'ora la cartella è la stessa: il lavoro esistente blocca il setup.
    timed = tmp_path / "[2026-10-05] BIOCHIMICA - ore 09.00"
    timed.mkdir()
    (timed / "info.yaml").write_text("stato: in_attesa_di_trascrizione\n")
    (timed / artifact).write_text("{}")
    with pytest.raises(SetupError):
        run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA", ora="09:00",
                  dest_dir=str(tmp_path), interactive=False, mock_asr=True)
    # Senza ora non la riprende: la nuova lezione prende "(2)" e quella esistente resta com'è.
    res = run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                    dest_dir=str(tmp_path), interactive=False, mock_asr=True)
    assert os.path.basename(res["lesson_dir"]) == "[2026-10-05] BIOCHIMICA (2)"
    assert (lesson / artifact).read_text() == "{}"


@pytest.mark.parametrize("mode", ["real", "mock", "skip"])
@pytest.mark.parametrize("storage", ["folders", "database"])
def test_single_wav_is_stored_as_m4a(tmp_path, monkeypatch, request, mode, storage):
    from pathlib import Path
    from rt.pipeline import setup
    from rt.core.state import read_info_yaml
    from rt.storage import fs

    if storage == "database":
        request.getfixturevalue("rt_db")
    audio = tmp_path / "lezione.wav"
    original = b"audio originale"
    audio.write_bytes(original)
    commands = []

    def convert(cmd, **kwargs):
        commands.append(cmd)
        Path(cmd[-1]).write_bytes(b"audio AAC")
        return subprocess.CompletedProcess(cmd, 0)

    def transcribe(cmd, label):
        out = Path(cmd[cmd.index("--output-dir") + 1]) / "asr.json"
        out.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "Test"}]}))
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(setup.shutil, "which", lambda name: name)
    monkeypatch.setattr(setup.subprocess, "run", convert)
    monkeypatch.setattr(setup, "_run_transcribe_with_spinner", transcribe)
    result = setup.run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                             dest_dir=str(tmp_path / "lessons"), interactive=False,
                             mock_asr=mode == "mock", skip_transcribe=mode == "skip")
    lesson = result["lesson_dir"]
    assert read_info_yaml(os.path.join(lesson, "info.yaml"))["file_audio"] == "lezione.m4a"
    assert fs.isfile(os.path.join(lesson, "lezione.m4a"))
    assert not fs.isfile(os.path.join(lesson, "lezione.wav"))
    assert result["audio_files"] == [os.path.join(lesson, "lezione.m4a")]
    assert audio.read_bytes() == original
    with fs.open(result["trascritto_md"], encoding="utf-8") as f:
        assert "file_audio: 'lezione.m4a'" in f.read()
    assert len(commands) == 1
    assert commands[0][commands[0].index("-af") + 1] == setup.AUDIO_NORMALIZATION_FILTER
    assert commands[0][-7:-1] == setup.AAC_OUTPUT_OPTIONS


@pytest.mark.parametrize("failure", ["missing", "exit", "timeout", "empty"])
def test_single_wav_conversion_falls_back_to_original(tmp_path, monkeypatch, failure):
    from pathlib import Path
    from rt.pipeline import setup
    from rt.core.state import read_info_yaml

    audio = tmp_path / "lezione.wav"
    audio.write_bytes(b"originale")
    monkeypatch.setattr(setup.shutil, "which", lambda _: None if failure == "missing" else "ffmpeg")

    def failed(cmd, **kwargs):
        if failure == "timeout":
            raise subprocess.TimeoutExpired(cmd, 3600)
        Path(cmd[-1]).write_bytes(b"")
        return subprocess.CompletedProcess(cmd, 1 if failure == "exit" else 0)

    monkeypatch.setattr(setup.subprocess, "run", failed)
    result = setup.run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                             dest_dir=str(tmp_path / "lessons"), skip_transcribe=True, interactive=False)
    lesson = Path(result["lesson_dir"])
    assert read_info_yaml(str(lesson / "info.yaml"))["file_audio"] == "lezione.wav"
    assert (lesson / "lezione.wav").read_bytes() == audio.read_bytes() == b"originale"
    assert not (lesson / "lezione.m4a").exists()


def test_single_m4a_is_copied_unchanged(tmp_path, monkeypatch):
    from pathlib import Path
    from rt.pipeline import setup

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"originale")

    def unexpected(*args, **kwargs):
        pytest.fail("Un m4a non deve essere convertito")

    monkeypatch.setattr(setup, "transcode_audio_for_storage", unexpected)
    result = setup.run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                             dest_dir=str(tmp_path / "lessons"), skip_transcribe=True, interactive=False)
    assert (Path(result["lesson_dir"]) / audio.name).read_bytes() == audio.read_bytes()


@pytest.mark.parametrize("storage", ["folders", "database"])
def test_merged_import_stores_only_combined_audio(tmp_path, monkeypatch, request, storage):
    from pathlib import Path
    from rt.pipeline import setup
    from rt.core.state import read_info_yaml
    from rt.storage import fs

    if storage == "database":
        request.getfixturevalue("rt_db")
    clips = [tmp_path / "prima.wav", tmp_path / "seconda.wav"]
    for clip in clips:
        clip.write_bytes(b"originale")

    def merge(audios, output):
        assert audios == [str(clip) for clip in clips]
        Path(output).write_bytes(b"audio unito")

    def transcribe(cmd, label):
        assert Path(cmd[-1]).name == "audio completo.m4a"
        (Path(cmd[cmd.index("--output-dir") + 1]) / "asr.json").write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "Test"}]}))
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(setup, "find_macparakeet_binary", lambda: "macparakeet-cli")
    monkeypatch.setattr(setup, "merge_audio_for_transcription", merge)
    monkeypatch.setattr(setup, "_run_transcribe_with_spinner", transcribe)
    result = setup.run_setup([str(clip) for clip in clips], date="2026-10-05", materia="BIOCHIMICA",
                             dest_dir=str(tmp_path / "lessons"), interactive=False)
    lesson = result["lesson_dir"]
    assert read_info_yaml(os.path.join(lesson, "info.yaml"))["file_audio"] == "audio completo.m4a"
    assert fs.isfile(os.path.join(lesson, "audio completo.m4a"))
    assert result["audio_files"] == [os.path.join(lesson, "audio completo.m4a")]
    for clip in clips:
        assert not fs.isfile(os.path.join(lesson, clip.name))
        assert clip.read_bytes() == b"originale"


@pytest.mark.parametrize("storage", ["folders", "database"])
@pytest.mark.parametrize("failure", ["dump", "markdown", "publish"])
@pytest.mark.parametrize("mode", ["mock", "cache", "merged"])
def test_setup_recovers_after_interrupted_raw_write(tmp_path, monkeypatch, request, storage, failure, mode):
    from pathlib import Path
    from rt.core import archive
    from rt.core.idempotency import compute_file_sha256
    from rt.core.segments import parse_segments_from_json
    from rt.pipeline import setup
    from rt.storage import fs

    if storage == "database":
        request.getfixturevalue("rt_db")
    audios = [tmp_path / "prima.m4a"]
    if mode == "merged":
        audios.append(tmp_path / "seconda.m4a")
    for audio in audios:
        audio.write_bytes(audio.name.encode())
    hashes = [compute_file_sha256(audio) for audio in audios]
    segments = [{"start": 0, "end": 1000, "text": "Prima frase"},
                {"start": 8000, "end": 9000, "text": "Seconda frase"}]
    if mode == "cache":
        archive.register_file(str(audios[0]), nome=audios[0].name, tipo="audio")
        archive.store_transcript(hashes[0], archive.transcript_engine(True), {
            "raw": {"segments": segments},
            "segments": [{"start_seconds": s["start"] / 1000, "end_seconds": s["end"] / 1000, "text_raw": s["text"]}
                         for s in segments],
        })

    transcriptions = []

    def merge(inputs, output):
        assert inputs == [str(audio) for audio in audios]
        Path(output).write_bytes(b"audio con una pausa di sette secondi")

    def transcribe(cmd, _label):
        transcriptions.append(Path(cmd[-1]).name)
        out = Path(cmd[cmd.index("--output-dir") + 1]) / "asr.json"
        out.write_text(json.dumps({"segments": segments}), encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(setup, "find_macparakeet_binary", lambda: "macparakeet-cli")
    monkeypatch.setattr(setup, "merge_audio_for_transcription", merge)
    monkeypatch.setattr(setup, "_run_transcribe_with_spinner", transcribe)
    created = []
    kwargs = dict(audio=[str(audio) for audio in audios], date="2026-10-05", materia="BIOCHIMICA",
                  dest_dir=str(tmp_path / "lessons"), interactive=False, mock_asr=mode != "merged",
                  on_lesson_created=created.append)
    dump = json.dump
    open_file = fs.open
    replace = fs.replace

    def broken_dump(data, stream, **options):
        if "trascritto grezzo.json" in str(stream.name):
            stream.write('{"segments": [')
            raise OSError("Scrittura interrotta")
        return dump(data, stream, **options)

    def broken_markdown(path, mode="r", **options):
        if mode == "w" and "trascritto grezzo.md" in os.path.basename(path):
            with open_file(path, mode, **options) as stream:
                stream.write("---\n")
            raise OSError("Scrittura interrotta")
        return open_file(path, mode, **options)

    def broken_replace(src, dst):
        if os.path.basename(dst) == "trascritto grezzo.md":
            raise OSError("Scrittura interrotta")
        return replace(src, dst)

    with monkeypatch.context() as fault:
        if failure == "dump":
            fault.setattr(json, "dump", broken_dump)
        elif failure == "markdown":
            fault.setattr(fs, "open", broken_markdown)
        else:
            fault.setattr(fs, "replace", broken_replace)
        with pytest.raises(OSError, match="Scrittura interrotta"):
            setup.run_setup(**kwargs)

    lesson = created[0]
    raw_path = os.path.join(lesson, "trascritto grezzo.json")
    md_path = os.path.join(lesson, "trascritto grezzo.md")
    assert not fs.isfile(md_path)
    assert fs.isfile(raw_path) == (failure == "publish")
    assert setup._resumable_setup_folder(lesson)
    if failure == "publish":
        saved_hash = compute_file_sha256(raw_path)

    resumed = setup.run_setup(**kwargs)
    assert resumed["lesson_dir"] == lesson
    assert resumed["status"] == "setup_completato"
    assert fs.isfile(md_path)
    if failure == "publish":
        assert compute_file_sha256(raw_path) == saved_hash
    if mode == "cache":
        assert [s.text_raw for s in parse_segments_from_json(raw_path)] == ["Prima frase", "Seconda frase"]
    if mode == "merged":
        assert transcriptions == ["audio completo.m4a"] * (1 if failure == "publish" else 2)
        assert [s.start_seconds for s in parse_segments_from_json(raw_path)] == [0, 8]
        with fs.open(md_path, encoding="utf-8") as stream:
            assert "**[00:08 - 00:09]** Seconda frase" in stream.read()
        assert resumed["audio_files"] == [os.path.join(lesson, "audio completo.m4a")]
    assert [compute_file_sha256(audio) for audio in audios] == hashes


@pytest.mark.parametrize("storage", ["folders", "database"])
def test_setup_atomically_publishes_metadata_placeholder(tmp_path, monkeypatch, request, storage):
    from rt.core.idempotency import compute_file_sha256
    from rt.pipeline import setup
    from rt.storage import fs

    if storage == "database":
        request.getfixturevalue("rt_db")
    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio originale")
    created = []
    kwargs = dict(audio=str(audio), date="2026-10-05", materia="BIOCHIMICA",
                  dest_dir=str(tmp_path / "lessons"), interactive=False, skip_transcribe=True,
                  on_lesson_created=created.append)
    replace = fs.replace

    def broken_replace(src, dst):
        if os.path.basename(dst) == "trascritto grezzo.md":
            raise OSError("Segnaposto interrotto")
        return replace(src, dst)

    with monkeypatch.context() as fault:
        fault.setattr(fs, "replace", broken_replace)
        with pytest.raises(OSError, match="Segnaposto interrotto"):
            setup.run_setup(**kwargs)
    assert not fs.isfile(os.path.join(created[0], "trascritto grezzo.md"))
    result = setup.run_setup(**kwargs)
    assert result["lesson_dir"] == created[0]
    assert result["status"] == "metadata_only"
    assert result["trascritto_json"] is None
    assert not setup._resumable_setup_folder(created[0])

    result = setup.run_setup(**dict(kwargs, skip_transcribe=False, mock_asr=True, force=True))
    with fs.open(result["trascritto_md"], encoding="utf-8") as stream:
        assert "Buongiorno" in stream.read()
    before = [compute_file_sha256(result[key]) for key in ("trascritto_json", "trascritto_md")]
    repeated = setup.run_setup(**dict(kwargs, force=True))
    assert repeated["status"] == "setup_completato"
    assert [compute_file_sha256(result[key]) for key in ("trascritto_json", "trascritto_md")] == before


@pytest.mark.parametrize("filename", ["trascritto grezzo.md", "segments_raw.json"])
def test_forced_setup_preserves_existing_raw_source(tmp_path, filename):
    from rt.core.idempotency import compute_file_sha256
    from rt.pipeline.setup import run_setup

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio nuovo")
    lesson = tmp_path / "[2026-10-05] BIOCHIMICA"
    lesson.mkdir()
    (lesson / "info.yaml").write_text("stato: pronto_per_rielaborazione\nfile_audio: lezione.m4a\n")
    stored_audio = lesson / audio.name
    stored_audio.write_bytes(b"audio originale")
    raw_source = lesson / filename
    content = ("**[00:00 - 00:03]** Fonte originale\n" if filename.endswith(".md")
               else '{"segments": [{"start": 0, "end": 3000, "text": "Fonte originale"}]}')
    raw_source.write_text(content, encoding="utf-8")
    before = [compute_file_sha256(path) for path in (raw_source, stored_audio, audio)]
    result = run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                       dest_dir=str(tmp_path), interactive=False, mock_asr=True, force=True)
    assert result["trascritto_json"] == (str(raw_source) if filename.endswith(".json") else None)
    assert [compute_file_sha256(path) for path in (raw_source, stored_audio, audio)] == before


@pytest.mark.parametrize("job_type", ["ingest_audio", "run_pipeline"])
def test_setup_job_can_recover_published_json_without_stt(tmp_path, monkeypatch, job_type):
    from rt.pipeline.setup import run_setup
    from rt.services import job_handlers, pipeline_service
    from rt.services.context import RunContext
    from rt.services.jobs import JobInfo, job_needs_stt
    from rt.storage import fs

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio")
    options = dict(date="2026-10-05", materia="BIOCHIMICA", dest_dir=str(tmp_path / "lessons"))
    assert job_needs_stt(job_type, {"inputs": [str(audio)], "options": options})
    replace = fs.replace
    created = []

    def broken_replace(src, dst):
        if os.path.basename(dst) == "trascritto grezzo.md":
            raise OSError("Pubblicazione interrotta")
        return replace(src, dst)

    with monkeypatch.context() as fault:
        fault.setattr(fs, "replace", broken_replace)
        with pytest.raises(OSError, match="Pubblicazione interrotta"):
            run_setup(str(audio), mock_asr=True, on_lesson_created=created.append, **options)

    lesson = created[0]
    job = JobInfo(id="setup", type=job_type, state="running", lesson_path=lesson,
                  payload={"inputs": [str(audio)], "options": options})
    assert not job_needs_stt(job.type, job.payload, job.lesson_path)
    monkeypatch.setattr(pipeline_service, "transcription_unavailable_reason", lambda *_args: "Motore non disponibile")
    monkeypatch.setattr(pipeline_service, "run_pipeline",
                        lambda inputs, options, ctx, **_: pipeline_service.ingest_audio(inputs, options, ctx))
    handler = getattr(job_handlers, f"{job_type}_job")
    assert handler(job, RunContext(lesson_dir=lesson)).lesson_path == lesson
    assert fs.isfile(os.path.join(lesson, "trascritto grezzo.md"))


def test_setup_does_not_keep_a_partially_copied_audio(tmp_path, monkeypatch):
    from pathlib import Path
    from rt.pipeline.setup import run_setup
    from rt.storage import fs

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio originale")
    created = []
    kwargs = dict(audio=str(audio), date="2026-10-05", materia="BIOCHIMICA", mock_asr=True,
                  dest_dir=str(tmp_path / "lessons"), on_lesson_created=created.append)

    def broken_copy(src, dst):
        assert src == str(audio)
        Path(dst).write_bytes(b"audio")
        raise OSError("Copia interrotta")

    with monkeypatch.context() as fault:
        fault.setattr(fs, "copy2", broken_copy)
        with pytest.raises(OSError, match="Copia interrotta"):
            run_setup(**kwargs)
    assert not (Path(created[0]) / audio.name).exists()
    result = run_setup(**kwargs)
    assert result["lesson_dir"] == created[0]
    assert Path(result["audio_files"][0]).read_bytes() == audio.read_bytes() == b"audio originale"


def test_setup_recovers_a_legacy_import_with_json_but_without_copied_audio(tmp_path):
    from pathlib import Path
    from rt.core.idempotency import compute_file_sha256
    from rt.pipeline.setup import run_setup

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio originale")
    lesson = tmp_path / "[2026-10-05] BIOCHIMICA"
    lesson.mkdir()
    (lesson / "info.yaml").write_text("stato: in_attesa_di_trascrizione\n", encoding="utf-8")
    raw_source = lesson / "trascritto grezzo.json"
    raw_source.write_text('{"segments": [{"start": 0, "end": 3000, "text": "Fonte originale"}]}', encoding="utf-8")
    before = compute_file_sha256(raw_source)

    result = run_setup(str(audio), date="2026-10-05", materia="BIOCHIMICA",
                       dest_dir=str(tmp_path), interactive=False, mock_asr=True)
    assert result["lesson_dir"] == str(lesson)
    assert Path(result["audio_files"][0]).read_bytes() == audio.read_bytes() == b"audio originale"
    assert compute_file_sha256(raw_source) == before
    assert "Fonte originale" in Path(result["trascritto_md"]).read_text(encoding="utf-8")


@pytest.mark.parametrize("storage", ["folders", "database"])
def test_setup_does_not_resume_a_different_recording_with_the_same_name(tmp_path, monkeypatch, request, storage):
    from rt.pipeline.setup import run_setup
    from rt.storage import fs

    if storage == "database":
        request.getfixturevalue("rt_db")
    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"prima")
    created = []
    options = dict(date="2026-10-05", materia="BIOCHIMICA", mock_asr=True,
                   dest_dir=str(tmp_path / "lessons"), on_lesson_created=created.append)
    replace = fs.replace

    def interrupt(src, dst):
        if os.path.basename(dst) == "trascritto grezzo.md":
            raise OSError("Pubblicazione interrotta")
        return replace(src, dst)

    with monkeypatch.context() as fault:
        fault.setattr(fs, "replace", interrupt)
        with pytest.raises(OSError, match="Pubblicazione interrotta"):
            run_setup(str(audio), **options)
    original = created[0]
    audio.write_bytes(b"seconda")
    second = run_setup(str(audio), **options)
    assert second["lesson_dir"] != original
    assert not fs.isfile(os.path.join(original, "trascritto grezzo.md"))
    with fs.open(second["audio_files"][0], "rb") as stream:
        assert stream.read() == b"seconda"
    audio.write_bytes(b"prima")
    assert run_setup(str(audio), **options)["lesson_dir"] == original


def test_setup_reserves_directory_until_publication(tmp_path):
    from pathlib import Path
    from rt.pipeline.setup import run_setup

    first, second = tmp_path / "prima.m4a", tmp_path / "seconda.m4a"
    first.write_bytes(b"prima")
    second.write_bytes(b"seconda")
    options = dict(date="2026-10-05", materia="BIOCHIMICA", mock_asr=True, dest_dir=str(tmp_path))
    concurrent = []

    def start_second(_path):
        concurrent.append(run_setup(str(second), **options))

    result = run_setup(str(first), on_lesson_created=start_second, **options)
    assert concurrent[0]["lesson_dir"] != result["lesson_dir"]
    assert Path(result["audio_files"][0]).read_bytes() == b"prima"
    assert Path(concurrent[0]["audio_files"][0]).read_bytes() == b"seconda"


def test_forced_transcription_cannot_mix_placeholder_audio_and_new_input(tmp_path):
    from pathlib import Path
    from rt.core import archive
    from rt.pipeline.setup import SetupError, run_setup
    from rt.storage import fs

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"prima")
    options = dict(date="2026-10-05", materia="BIOCHIMICA", dest_dir=str(tmp_path))
    result = run_setup(str(audio), skip_transcribe=True, **options)
    audio.write_bytes(b"seconda")
    with pytest.raises(SetupError):
        run_setup(str(audio), mock_asr=True, force=True, **options)
    assert not archive.find(fs.sha256(audio))
    assert Path(result["audio_files"][0]).read_bytes() == b"prima"
    assert not (Path(result["lesson_dir"]) / "trascritto grezzo.json").exists()


def test_claim_does_not_parse_a_transcript_under_sqlite_write_lock(tmp_path, monkeypatch, rt_db):
    from rt.core import segments
    from rt.db.session import in_session
    from rt.services.jobs import DbJobQueue

    audio = tmp_path / "voce.m4a"
    audio.write_bytes(b"voce")
    lesson = tmp_path / "lezione"
    lesson.mkdir()
    (lesson / "info.yaml").write_text("stato: in_attesa_di_trascrizione\n")
    (lesson / "trascritto grezzo.json").write_text('{"segments":[{"start":0,"end":1000,"text":"Voce"}]}')
    queue = DbJobQueue(rt_db)
    job = queue.enqueue("run_pipeline", str(lesson), {"inputs": [str(audio)]})
    parse = segments.parse_segments_from_json
    reads = []

    def tracked(path):
        reads.append(in_session(rt_db))
        return parse(path)

    monkeypatch.setattr(segments, "parse_segments_from_json", tracked)
    assert queue.claim("worker", can_transcribe=False).id == job
    assert True not in reads
