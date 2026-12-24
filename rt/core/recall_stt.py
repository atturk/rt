"""
rt.core.recall_stt
Trascrizione delle risposte vocali durante l'active recall. Riusa il binario
macparakeet-cli già usato per le lezioni (rt/pipeline/setup.py::find_macparakeet_binary),
adattato a un singolo file breve invece che a una lezione intera.
"""
import json
import os
import shutil
import subprocess
import tempfile
import threading

# Una trascrizione alla volta per processo: registrazione e file caricato insieme vanno in coda
# invece di far girare due motori (memoria doppia, macparakeet/ONNX in parallelo).
_ENGINE_LOCK = threading.Lock()


def transcribe_voice_answer(audio_path: str, stt_engine: str = "local") -> str:
    with _ENGINE_LOCK:
        return _transcribe_voice_answer(audio_path, stt_engine)


def _transcribe_voice_answer(audio_path: str, stt_engine: str = "local") -> str:
    """Trascrive un breve file audio (risposta vocale) e ritorna il testo concatenato dei segmenti.

    Solleva un'eccezione chiara se la trascrizione non è possibile (motore non pronto/comando fallito,
    o motore non ancora implementato)."""
    if stt_engine in ("local", "macparakeet", "parakeet"):
        from rt.core.config import effective_engine
        stt_engine = effective_engine(stt_engine)
    if stt_engine == "macparakeet":
        from rt.pipeline.setup import find_macparakeet_binary

        parakeet_bin = find_macparakeet_binary()
        if not parakeet_bin:
            raise RuntimeError(
                "Il motore di trascrizione di RT non è pronto. Scaricalo da Impostazioni → Componenti."
            )

        temp_dir = tempfile.mkdtemp(prefix="recall_stt_")
        try:
            audio_abs = os.path.abspath(audio_path)
            cmd = [
                parakeet_bin,
                "transcribe",
                "--format",
                "json",
                "--no-diarize",
                "--no-history",
                "--parakeet-model",
                "v3",
                "--output-dir",
                temp_dir,
                audio_abs,
            ]
            from rt.core.win_console import win_subprocess_kwargs
            result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                    **win_subprocess_kwargs())

            raw_data = None
            if os.path.exists(temp_dir):
                json_files = [f for f in os.listdir(temp_dir) if f.endswith(".json")]
                if json_files:
                    json_file_path = os.path.join(temp_dir, json_files[0])
                    try:
                        with open(json_file_path, "r", encoding="utf-8") as f:
                            raw_data = json.load(f)
                    except Exception:
                        raw_data = None

            if result.returncode != 0 or raw_data is None:
                raise RuntimeError(
                    f"Trascrizione macparakeet-cli fallita (codice uscita: {result.returncode}). Dettagli: {result.stderr.strip()}"
                )

            raw_text = raw_data.get("rawTranscript") or raw_data.get("text")
            if raw_text:
                return raw_text.strip()

            segments = raw_data.get("transcriptSegments", raw_data.get("segments", []))
            text = " ".join(s.get("text", "").strip() for s in segments if isinstance(s, dict) and s.get("text", "").strip())
            return text.strip()
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    elif stt_engine == "parakeet":
        from rt.core.onnx_stt import transcribe_onnx
        return transcribe_onnx(audio_path)["rawTranscript"]

    elif stt_engine == "custom":
        from rt.core.config import load_config, load_env_file
        from rt.core.custom_stt import transcribe_custom
        load_env_file()
        cfg = load_config().transcription
        result = transcribe_custom(audio_path, cfg.base_url, cfg.model, cfg.timeout_seconds)
        return result["rawTranscript"]

    elif stt_engine == "api":
        raise NotImplementedError("Il vecchio motore 'api' non è implementato: scegli 'custom' nella configurazione.")

    else:
        raise ValueError(f"stt_engine non riconosciuto: '{stt_engine}'.")
