"""
rt.services.settings_service
Impostazioni modificabili da web e API (credenziali, route dei job LLM, Telegram, motore di
trascrizione, cartella lezioni), salvate senza riscrivere il resto del YAML. Spostato dalla
vecchia web Gradio (RT4-E4).
"""
from __future__ import annotations

import os
from pathlib import Path
import re
from typing import Any, Dict
from urllib.parse import urlparse


from rt.core.config import JobRoutingConfig, KNOWN_PROVIDER_DEFAULT_BASE_URLS, find_job_yaml_paths, load_config, classifier_job
from rt.llm.credentials import CredentialRef, GLOBAL_CREDENTIALS
from rt.services import config_service


def general_config_path(project_root: Path) -> Path:
    """Usa la stessa precedenza di load_config(): config/ nella cwd, poi nel progetto."""
    return config_service.general_config_path(project_root)


def _read_yaml(path: Path) -> dict[str, Any]:
    return config_service.read_yaml(path)


def _atomic_yaml(path: Path, data: dict[str, Any]) -> None:
    config_service.write_yaml_atomic(path, data)


def _env_path(project_root: Path) -> Path:
    return config_service.env_path(project_root)


def _save_secret(project_root: Path, env_var: str, secret: str) -> None:
    config_service.set_secret(env_var, secret, path=_env_path(project_root))


def _secrets_unreadable() -> bool:
    """True se l'archivio cifrato c'è ma non si apre: le chiavi nuove vanno nel .env."""
    from rt.security.secrets import store_unreadable
    try:
        return store_unreadable()
    except Exception:  # noqa: BLE001 - un controllo di stato non blocca le Impostazioni
        return False


def _validate_secret(secret: str) -> None:
    config_service.validate_secret(secret)


def credential_names(project_root: Path, provider: str | None = None) -> list[str]:
    entries = _read_yaml(general_config_path(project_root)).get("credentials") or []
    return [item["name"] for item in entries if isinstance(item, dict) and item.get("name")
            and (provider is None or item.get("provider") == provider)]


def save_credential(project_root: Path, provider: str, name: str, api_key: str) -> str:
    if provider not in {"openrouter", "deepseek", "google", "openai_compatible"}:
        raise ValueError("Provider non supportato.")
    name = name.strip().lower().replace("-", "_")
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,49}", name):
        raise ValueError("Usa un nome breve con lettere, numeri e _.")
    path = general_config_path(project_root)
    data = _read_yaml(path)
    entries = data.setdefault("credentials", [])
    if not isinstance(entries, list):
        raise ValueError("La sezione credentials non è valida.")
    existing = next((item for item in entries if isinstance(item, dict) and item.get("name") == name), None)
    if existing and existing.get("provider") != provider:
        raise ValueError("Questo nome appartiene a un altro provider.")
    env_var = (existing.get("env_var") if existing else None) or f"RT_{name.upper()}_API_KEY"
    _validate_secret(api_key.strip())
    _save_secret(project_root, env_var, api_key.strip())
    if not existing:
        entries.append({"name": name, "provider": provider, "env_var": env_var})
        _atomic_yaml(path, data)
    GLOBAL_CREDENTIALS.register(CredentialRef(name=name, provider=provider, env_var=env_var))
    return name


# Ruoli modificabili dalla web. I ripieghi per tipo di errore (fallback.timeout, ...) restano
# supportati dal motore per chi li scrive a mano nei YAML, ma la web non li espone più.
ROUTE_ROLES = ("primary", "secondary")


def _legacy_recall_path(paths: dict[str, str]) -> Path | None:
    names = ("recall_quiz", "recall_mirata", "recall_vasta",
             "recall_eval_mirata", "recall_eval_vasta")
    candidates = [Path(paths[name]) for name in names if name in paths]
    for path in candidates:
        data = _read_yaml(path)
        route = (data.get("primary_routes") or [data.get("primary") or {}])[0]
        if isinstance(route, dict) and route.get("model"):
            return path
    return candidates[0] if candidates else None


def route_settings(project_root: Path, job: str, role: str) -> tuple[str, str, str, str, bool]:
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    if job == "recall" and job not in paths:
        previous = _legacy_recall_path(paths)
        if previous:
            paths[job] = str(previous)
    data = _read_yaml(Path(paths[job])) if job in paths else {}
    if role in {"primary", "secondary"}:
        route = data.get(role) or {}
        if role == "primary" and data.get("primary_routes"):
            route = data["primary_routes"][0]
    else:
        route = (data.get("fallback") or {}).get(role) or {}
    provider = route.get("provider") or "openrouter"
    return (provider, route.get("credential") or "", route.get("model") or "",
            route.get("base_url") or KNOWN_PROVIDER_DEFAULT_BASE_URLS.get(provider, ""),
            bool(role == "primary" and data.get("round_robin")))


def _route_dict(project_root: Path, job: str, role: str) -> dict:
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    if job == "recall" and job not in paths:
        previous = _legacy_recall_path(paths)
        if previous:
            paths[job] = str(previous)
    data = _read_yaml(Path(paths[job])) if job in paths else {}
    if role in {"primary", "secondary"}:
        route = data.get(role) or {}
        if role == "primary" and data.get("primary_routes"):
            route = data["primary_routes"][0]
    else:
        route = (data.get("fallback") or {}).get(role) or {}
    return route


def route_batch(project_root: Path, job: str, role: str) -> bool:
    return bool(_route_dict(project_root, job, role).get("batch", False))


def route_temperature(project_root: Path, job: str) -> float | None:
    value = _route_dict(project_root, job, "primary").get("temperature")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def save_phase_temperature(project_root: Path, job: str, temperature: float | None) -> str:
    """Temperatura della route primaria di una fase (anche di tutte le chiavi in rotazione); None = consigliata."""
    from rt.llm.temperature import TEMPERATURE_MAX, TEMPERATURE_MIN, clamp_temperature
    if temperature is not None and not (TEMPERATURE_MIN <= float(temperature) <= TEMPERATURE_MAX):
        raise ValueError(f"La temperatura va da {TEMPERATURE_MIN:g} a {TEMPERATURE_MAX:g}.")
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    if job == "recall" and job not in paths:
        previous = _legacy_recall_path(paths)
        if previous:
            paths[job] = str(previous)
    if job not in paths:
        raise ValueError("Assegna prima un modello a questa fase.")
    path = Path(paths[job])
    data = _read_yaml(path)
    if not (data.get("primary") or {}).get("model"):
        raise ValueError("Assegna prima un modello a questa fase.")
    value = clamp_temperature(temperature)
    for route in [data.get("primary") or {}, *(data.get("primary_routes") or [])]:
        if value is None:
            route.pop("temperature", None)
        else:
            route["temperature"] = value
    load_config()
    JobRoutingConfig.model_validate(data)
    _atomic_yaml(path, data)
    return "Temperatura salvata."


def route_round_robin_keys(project_root: Path, job: str) -> list[str]:
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    data = _read_yaml(Path(paths[job])) if job in paths else {}
    return [route["credential"] for route in (data.get("primary_routes") or [])
            if isinstance(route, dict) and route.get("credential")]


def save_route(project_root: Path, job: str, role: str, provider: str,
               credential: str, model: str, base_url: str, round_robin: bool,
               round_robin_credentials: list[str] | None = None,
               batch: bool = False) -> str:
    if role not in ROUTE_ROLES or provider not in (*KNOWN_PROVIDER_DEFAULT_BASE_URLS, "openai_compatible"):
        raise ValueError("Ruolo o provider non riconosciuto.")
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    if job in {"enrichment_writer", "enrichment_visualizer", "enrichment_judge", "enrichment_image", "study_chat"} and job not in paths:
        target = general_config_path(project_root).parent / "rt" / f"{job}.yaml"
        target.parent.mkdir(parents=True, exist_ok=True)
        _atomic_yaml(target, {"primary": {}})
        paths[job] = str(target)
    if job == "recall" and job not in paths:
        target = general_config_path(project_root).parent / "telegram" / "recall.yaml"
        target.parent.mkdir(parents=True, exist_ok=True)
        previous = _legacy_recall_path(paths)
        _atomic_yaml(target, _read_yaml(previous) if previous else {"primary": {}})
        paths["recall"] = str(target)
    if job not in paths:
        raise ValueError("Job LLM non trovato.")
    model = model.strip()
    if not model:
        raise ValueError("Inserisci l'identificativo del modello.")
    names = credential_names(project_root, provider)
    selected_names = round_robin_credentials if round_robin_credentials is not None else names
    if role == "primary" and round_robin:
        if len(selected_names) < 2 or len(set(selected_names)) != len(selected_names):
            raise ValueError("Per la rotazione servono almeno due chiavi dello stesso provider.")
        if any(name not in names for name in selected_names):
            raise ValueError("La rotazione contiene una chiave non associata al provider scelto.")
        credential = selected_names[0]
    elif credential not in names:
        raise ValueError("Seleziona una chiave del provider scelto.")
    base_url = base_url.strip().rstrip("/")
    if provider == "openai_compatible" and not base_url:
        raise ValueError("Il provider OpenAI-compatible richiede un Base URL.")
    path = Path(paths[job])
    data = _read_yaml(path)
    previous = ((data.get("fallback") or {}).get(role) if role not in {"primary", "secondary"}
                else (data.get(role) or {}))
    route = {**previous, "provider": provider, "credential": credential, "model": model}
    route.pop("base_url", None)
    if batch:
        route["batch"] = True
    else:
        route.pop("batch", None)
    if previous.get("provider") != provider:
        route.pop("provider_routing", None)
    if base_url and base_url != KNOWN_PROVIDER_DEFAULT_BASE_URLS.get(provider):
        route["base_url"] = base_url
    if role == "primary":
        if round_robin:
            data["primary_routes"] = [{**route, "credential": name} for name in selected_names]
            data["round_robin"] = True
            data["primary"] = data["primary_routes"][0]
        else:
            data["primary"] = route
            data.pop("primary_routes", None)
            data["round_robin"] = False
    elif role == "secondary":
        data["secondary"] = route
    else:
        data.setdefault("fallback", {})[role] = route
    load_config()  # registra le credenziali dichiarate prima della validazione
    JobRoutingConfig.model_validate(data)
    _atomic_yaml(path, data)
    return f"Modello {role} salvato per {job}."


def clear_route(project_root: Path, job: str, role: str) -> str:
    """Toglie la route secondaria di un job: resta solo la primaria. La primaria non si elimina
    (è l'assegnazione della fase)."""
    if role != "secondary":
        raise ValueError("Si può eliminare solo la route secondaria.")
    paths = find_job_yaml_paths(str(general_config_path(project_root).parent))
    if job not in paths:
        return f"Nessun modello secondario per {job}."
    path = Path(paths[job])
    data = _read_yaml(path)
    if "secondary" not in data:
        return f"Nessun modello secondario per {job}."
    data.pop("secondary", None)
    # La vecchia rotazione primaria+secondaria (senza primary_routes) senza secondaria non ha senso.
    if data.get("round_robin") and not data.get("primary_routes"):
        data["round_robin"] = False
    load_config()
    JobRoutingConfig.model_validate(data)
    _atomic_yaml(path, data)
    return f"Modello secondario eliminato per {job}."


# Chiavi delle vecchie versioni (bot nei gruppi con i topic): si tolgono al primo salvataggio.
_LEGACY_TELEGRAM_KEYS = ("topics", "topic_names", "misc_topic_id", "default_channel", "wait_timeout_seconds")


def save_telegram(project_root: Path, token: str, chat_id: str) -> str:
    """Token del bot (segreto) e ID della chat personale in cui arrivano le notifiche."""
    if token.strip():
        _validate_secret(token.strip())
    if chat_id.strip():
        _validate_secret(chat_id.strip())
        if not re.fullmatch(r"-?\d+", chat_id.strip()):
            raise ValueError("Chat ID non valido.")
    path = general_config_path(project_root)
    data = _read_yaml(path)
    telegram = data.get("telegram")
    if isinstance(telegram, dict) and any(k in telegram for k in _LEGACY_TELEGRAM_KEYS):
        for key in _LEGACY_TELEGRAM_KEYS:
            telegram.pop(key, None)
        _atomic_yaml(path, data)
    if token.strip():
        _save_secret(project_root, "RT_TELEGRAM_BOT_TOKEN", token.strip())
    if chat_id.strip():
        # Il chat id non è un segreto: resta in .env anche con l'archivio cifrato.
        config_service.set_env_var(_env_path(project_root), "RT_TELEGRAM_CHAT_ID", chat_id.strip(), quote=True)
    return "Impostazioni Telegram salvate."


def set_telegram_enabled(project_root: Path, enabled: bool) -> str:
    """Accende o spegne le notifiche Telegram (telegram.enabled nella configurazione generale)."""
    path = general_config_path(project_root)
    data = _read_yaml(path)
    telegram = data.setdefault("telegram", {})
    if not isinstance(telegram, dict):
        raise ValueError("Configurazione Telegram non valida.")
    telegram["enabled"] = bool(enabled)
    _atomic_yaml(path, data)
    return "Notifiche Telegram attivate." if enabled else "Notifiche Telegram disattivate."


def save_telegram_notify(project_root: Path, notify: dict[str, bool]) -> dict[str, bool]:
    """Salva quali eventi inviano notifiche Telegram (telegram.notify)."""
    from rt.core.config import DEFAULT_TELEGRAM_NOTIFY
    unknown = [k for k in (notify or {}) if k not in DEFAULT_TELEGRAM_NOTIFY]
    if unknown:
        raise ValueError(f"Evento notifica sconosciuto: {', '.join(unknown)}.")
    path = general_config_path(project_root)
    data = _read_yaml(path)
    telegram = data.setdefault("telegram", {})
    if not isinstance(telegram, dict):
        raise ValueError("Configurazione Telegram non valida.")
    merged = dict(DEFAULT_TELEGRAM_NOTIFY)
    existing = telegram.get("notify") if isinstance(telegram.get("notify"), dict) else {}
    for key, val in existing.items():
        if key in DEFAULT_TELEGRAM_NOTIFY:
            merged[key] = bool(val)
    for key, val in (notify or {}).items():
        merged[key] = bool(val)
    telegram["notify"] = merged
    _atomic_yaml(path, data)
    return merged


def transcription_engines(cfg: Any = None) -> Dict[str, Any]:
    """Implementazione locale risolta per questo computer e stato dei componenti STT."""
    from rt.core import components, onnx_stt
    from rt.core.config import default_engine, effective_engine, is_apple_silicon, load_config
    from rt.pipeline.setup import find_macparakeet_binary

    if cfg is None:
        try:
            cfg = load_config().transcription
        except Exception:
            cfg = default_engine()
    resolved = effective_engine(cfg)
    mac_available = is_apple_silicon()
    mac_installed = mac_available and (
        components.macparakeet_ready()
        or (bool(find_macparakeet_binary()) and not components._macparakeet_incomplete_download())
    )
    parakeet_available = onnx_stt.available()
    return {
        "recommended": "local",
        "effective_engine": resolved,
        "macparakeet_fallback": False,
        "macparakeet_available": mac_available,
        "macparakeet_installed": mac_installed,
        "parakeet_available": parakeet_available,
        "parakeet_model_ready": onnx_stt.model_ready(),
    }


def save_transcription(project_root: Path, engine: str, base_url: str,
                       model: str, api_key: str) -> str:
    if api_key.strip():
        _validate_secret(api_key.strip())
    if engine in ("macparakeet", "parakeet"):
        engine = "local"
    if engine not in {"local", "custom"}:
        raise ValueError("Motore STT non riconosciuto.")
    base_url, model = base_url.strip().rstrip("/"), model.strip()
    if engine == "custom":
        parsed = urlparse(base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("Inserisci un Base URL HTTP valido per il server STT.")
        if not model:
            raise ValueError("Inserisci l'ID del modello STT.")
    path = general_config_path(project_root)
    data = _read_yaml(path)
    data["transcription"] = {**(data.get("transcription") or {}),
                              "engine": engine, "base_url": base_url or None,
                              "model": model or None}
    telegram = data.setdefault("telegram", {})
    telegram.setdefault("recall", {})["stt_engine"] = engine
    _atomic_yaml(path, data)
    if api_key.strip():
        _save_secret(project_root, "RT_STT_API_KEY", api_key.strip())
    return "Motore di trascrizione salvato."


WORKER_CONCURRENCY = 4


# Avvisi della web che si possono nascondere con "Non mostrare più" (salvati in ui.dismissed_notices).
NOTICES = ("preview_edit_beta", "preview_edit_issues", "setup_wizard")


def save_notice(project_root: Path, notice: str, dismissed: bool) -> str:
    """Nasconde (o rimostra) un avviso della web per tutti i browser: vale lato server."""
    if notice not in NOTICES:
        raise ValueError(f"Avviso sconosciuto: {notice}.")
    path = general_config_path(project_root)
    data = _read_yaml(path)
    ui = dict(data.get("ui") or {})
    current = [n for n in (ui.get("dismissed_notices") or []) if n in NOTICES and n != notice]
    ui["dismissed_notices"] = sorted(current + ([notice] if dismissed else []))
    data["ui"] = ui
    _atomic_yaml(path, data)
    return "Preferenza salvata."


# ---------------------------------------------------------------------------
# Vista d'insieme e pricing (RT4-E4): usate dall'API. Nessun valore segreto esce da qui.
# ---------------------------------------------------------------------------

def secret_is_set(env_var: str, *, reload_env: bool = True) -> bool:
    if reload_env:
        from rt.core.config import load_env_file
        load_env_file()
    value = os.environ.get(env_var, "").strip()
    return bool(value) and value != "test-disabled-token"


def telegram_value(field: str, *, reload_env: bool = True) -> str:
    """Valore completo del token del bot o del Chat ID ("" se non impostato). Solo per
    l'endpoint di rivelazione su richiesta esplicita: snapshot() ne espone solo l'anteprima."""
    if reload_env:
        from rt.core.config import load_env_file
        load_env_file()
    env_var = {"bot_token": "RT_TELEGRAM_BOT_TOKEN", "chat_id": "RT_TELEGRAM_CHAT_ID"}[field]
    value = (os.environ.get(env_var) or "").strip()
    return "" if value == "test-disabled-token" else value


def mask_value(value: str) -> str | None:
    """Anteprima parzialmente nascosta: primi e ultimi caratteri (es. 1234…wXyZ)."""
    if not value:
        return None
    n = 4 if len(value) >= 12 else 2 if len(value) >= 6 else 0
    return f"{value[:n]}…{value[-n:]}" if n else "…"


def snapshot(project_root: Path) -> dict[str, Any]:
    """Tutte le impostazioni modificabili, come le mostra la pagina Impostazioni."""
    from rt.core.config import load_env_file
    from rt.security.secrets import default_store_path
    from rt.services.connections_service import PHASES, list_connections, phase_selection
    load_env_file()
    cfg = load_config()
    general = _read_yaml(general_config_path(project_root))
    credentials = []
    for item in general.get("credentials") or []:
        if isinstance(item, dict) and item.get("name"):
            env_var = item.get("env_var") or ""
            credentials.append({"name": item["name"], "provider": item.get("provider") or "",
                                "env_var": env_var,
                                "set": bool(env_var) and secret_is_set(env_var, reload_env=False)})
    set_by_name = {c["name"]: c["set"] for c in credentials}
    connections = []
    all_connections = list_connections(project_root)  # legge molti YAML: una volta sola
    from rt.llm.pricing import auto_pricing, openrouter_batch_models
    from rt.llm.providers import get_provider
    has_openrouter_models = any(
        (conn.get("provider") or "") == "openrouter" and conn.get("models")
        for conn in all_connections
    )
    known_or_batch = set(openrouter_batch_models(fetch=False)) if has_openrouter_models else set()
    for conn in all_connections:
        prov_name = conn.get("provider") or ""
        try:
            supports_batch = bool(get_provider(prov_name).supports_batch)
        except ValueError:
            supports_batch = False
        conn_models = list(conn.get("models") or [])
        if supports_batch and prov_name == "openrouter":
            batch_models = [
                m[:-len(":batch")] if m.endswith(":batch") else m
                for m in conn_models
                if m.endswith(":batch") or m.lower().strip() in known_or_batch
            ]
            # Preserva ordine senza duplicati
            batch_models = list(dict.fromkeys(batch_models))
        elif supports_batch:
            batch_models = list(conn_models)
        else:
            batch_models = []
        connections.append({
            "name": conn["name"], "provider": prov_name, "base_url": conn.get("base_url") or "",
            "models": conn_models,
            "supports_batch": supports_batch,
            "batch_models": batch_models,
            "credentials": [{"name": n, "set": set_by_name.get(n, False)} for n in conn.get("credentials") or []],
        })
    from rt.llm.temperature import model_supports_temperature, recommended_temperature
    provider_of = {c["name"]: c["provider"] for c in connections}
    phases = []
    for job, label in PHASES:
        connection, model = phase_selection(project_root, job, all_connections)
        phases.append({
            "job": job,
            "label": label,
            "connection": connection,
            "model": model,
            "batch": route_batch(project_root, job, "primary"),
            "temperature": route_temperature(project_root, job) if model else None,
            "recommended_temperature": recommended_temperature(job, model),
            # le immagini non hanno temperatura; per gli altri: False solo se il listino lo dice
            "temperature_supported": (False if job == "enrichment_image"
                                      else model_supports_temperature(provider_of.get(connection), model)),
        })
    or_conn_names = {c["name"] for c in connections if c["provider"] == "openrouter"}
    or_models: list[str] = []
    for c in connections:
        if c["name"] in or_conn_names:
            or_models.extend(m for m in c["models"] if m)
    for p in phases:
        if p["connection"] in or_conn_names and p["model"]:
            or_models.append(p["model"])
    auto_pricing_map: dict[str, dict[str, dict[str, Any]]] = {}
    for model_name in dict.fromkeys(or_models):
        info = auto_pricing("openrouter", model_name)
        if info is not None:
            auto_pricing_map.setdefault("openrouter", {})[model_name] = info
    return {
        "transcription": {
            "engine": "custom" if cfg.transcription.engine == "custom" else "local",
            "base_url": cfg.transcription.base_url,
            "model": cfg.transcription.model, "api_key_set": secret_is_set("RT_STT_API_KEY", reload_env=False),
            **transcription_engines(cfg.transcription),
        },
        "telegram": {
            "enabled": cfg.telegram.enabled,
            "bot_token_set": secret_is_set("RT_TELEGRAM_BOT_TOKEN", reload_env=False),
            "bot_token_preview": mask_value(telegram_value("bot_token", reload_env=False)),
            "chat_id_set": bool(telegram_value("chat_id", reload_env=False)),
            "chat_id_preview": mask_value(telegram_value("chat_id", reload_env=False)),
            "notify": dict(cfg.telegram.notify),
        },
        "worker": {"running": _running_workers()},
        "notices": {"dismissed": [n for n in cfg.ui.dismissed_notices if n in NOTICES]},
        "phases": phases,
        "connections": connections,
        "credentials": credentials,
        "pricing": general.get("pricing") or {},
        "auto_pricing": auto_pricing_map,
        "preferences": {
            "soglia_spesa_lezione_usd": cfg.pipeline.lesson_spend_limit_usd,
            "modalita_scaletta": cfg.ui.outline_mode,
            "secondi_approvazione": cfg.ui.outline_auto_approval_seconds,
            "sfondo_gruppi": {"none": "niente", "gray": "grigi", "colors": "colori"}.get(cfg.ui.group_background, cfg.ui.group_background),
            "modalita_arricchimento": {"off": "disattivata", "manual": "manuale", "pipeline": "automatica"}[classifier_job(cfg,"enrichment").mode],
            "chiusura_x": {"background": "background", "quit": "esci"}.get(getattr(cfg.ui, "close_action", "background"), "background"),
            "avvia_all_accesso": bool(getattr(cfg.ui, "start_at_login", True)),
        },
        "stati_studio": [s.model_dump() if hasattr(s, "model_dump") else dict(s) for s in getattr(cfg.ui, "study_statuses", [])],
        "ordine_stati_studio": getattr(cfg.ui, "study_status_order", []) or ["da-imparare", "in-apprendimento", "appreso", "ignorata"],
        "rewrite": {
            "context_mode": getattr(cfg.rewrite, "context_mode", "macro"),
            "parallel_macros": getattr(cfg.rewrite, "parallel_macros", 4),
        },
        "secrets_encrypted": default_store_path().is_file(),
        "secrets_unreadable": _secrets_unreadable(),
        "data_dir": _data_dir(),
        # Primo avvio: senza connessioni non gira niente, la SPA porta alla configurazione
        # guidata finché non se ne crea una o si sceglie "Configura dopo" (avviso setup_wizard).
        "setup_required": not connections and "setup_wizard" not in cfg.ui.dismissed_notices,
    }


def _running_workers() -> int:
    """Worker (thread) attivi ora: con 'rt web' sono i job che possono girare insieme."""
    try:
        from rt.services.jobs import _optional_queue
        queue = _optional_queue()
        return len(queue.live_workers()) if queue is not None else 0
    except Exception:
        return 0


def _data_dir() -> str | None:
    """Cartella di rt.db e media/ per questo processo (None se il DB è disattivato). Cambiando
    la cartella delle lezioni, il DB predefinito si sposta al prossimo avvio di RT."""
    from rt.db.engine import current_database_url
    from rt.storage import fs
    try:
        return fs.data_dir() if current_database_url() else None
    except Exception:  # noqa: BLE001 - configurazione illeggibile: la pagina mostra solo il resto
        return None


def save_pricing(project_root: Path, pricing: dict[str, dict[str, dict[str, Any]]]) -> dict[str, Any]:
    """Sostituisce il pricing custom (provider -> modello -> prezzi per 1M token)."""
    from rt.llm.pricing import ModelPricing
    clean: dict[str, dict[str, Any]] = {}
    for provider, models in (pricing or {}).items():
        if not str(provider).strip() or not isinstance(models, dict):
            raise ValueError("Pricing non valido: serve provider -> modello -> prezzi.")
        clean[str(provider).strip()] = {
            str(model).strip(): ModelPricing.model_validate(values).model_dump(exclude_none=True)
            for model, values in models.items() if str(model).strip()
        }
    path = general_config_path(project_root)
    data = _read_yaml(path)
    if clean:
        data["pricing"] = clean
    else:
        data.pop("pricing", None)
    _atomic_yaml(path, data)
    return clean

def save_secret_by_name(project_root: Path, name: str, value: str) -> str:
    """Salva un segreto dichiarato in configurazione (chiave API di una credenziale, token
    Telegram, chiave STT). Restituisce dove è finito: "store" o "env"."""
    from rt.services.secrets_service import secret_names_from_config
    if name not in secret_names_from_config(general_config_path(project_root)):
        raise KeyError(name)
    _validate_secret(value.strip())
    return config_service.set_secret(name, value.strip(), path=_env_path(project_root))


def delete_secret_by_name(project_root: Path, name: str) -> list[str]:
    """Elimina un segreto dichiarato (archivio cifrato, .env, ambiente del processo), come
    'rt secrets unset'. La credenziale resta dichiarata: la chiave risulta "Mancante"."""
    from rt.services.secrets_service import secret_names_from_config
    if name not in secret_names_from_config(general_config_path(project_root)):
        raise KeyError(name)
    return config_service.unset_secret(name, path=_env_path(project_root))


def save_preferences(project_root: Path, preferences: dict[str, Any]) -> dict[str, Any]:
    path = general_config_path(project_root)
    data = _read_yaml(path)
    from rt.core.config import RTConfig, ClassifierJobConfig
    from rt.services.classifier_settings import write_classifier
    cfg = RTConfig.model_validate(data)
    ui_data = data.setdefault("ui", {})
    if "soglia_spesa_lezione_usd" in preferences:
        data.setdefault("pipeline", {})["lesson_spend_limit_usd"] = preferences["soglia_spesa_lezione_usd"]

    bg_val = preferences.get("sfondo_gruppi", {"none": "niente", "gray": "grigi", "colors": "colori"}.get(cfg.ui.group_background, "colori"))
    bg_canonical = {"niente": "none", "grigi": "gray", "colori": "colors"}.get(bg_val, bg_val)
    if "sfondo_gruppi" in preferences:
        ui_data["group_background"] = bg_canonical

    mode = preferences.get("modalita_scaletta", cfg.ui.outline_mode)
    if mode not in ("auto", "timer", "manual"):
        raise ValueError(f"Modalità scaletta non valida: {mode}")
    if "modalita_scaletta" in preferences:
        ui_data["outline_mode"] = mode

    secs = int(preferences.get("secondi_approvazione", cfg.ui.outline_auto_approval_seconds))
    if secs < 1 or secs > 3600:
        raise ValueError("I secondi di approvazione devono essere compresi tra 1 e 3600.")
    if "secondi_approvazione" in preferences:
        ui_data["outline_auto_approval_seconds"] = secs

    close_val = preferences.get(
        "chiusura_x",
        {"background": "background", "quit": "esci"}.get(cfg.ui.close_action, "background"),
    )
    close_canonical = {"esci": "quit", "quit": "quit", "background": "background"}.get(close_val, "background")
    if "chiusura_x" in preferences:
        ui_data["close_action"] = close_canonical

    start_at_login = bool(preferences.get("avvia_all_accesso", cfg.ui.start_at_login))
    if "avvia_all_accesso" in preferences:
        ui_data["start_at_login"] = start_at_login

    classifier = cfg.classifier
    current_mode = classifier_job(cfg, "enrichment").mode
    enr_val = preferences.get("modalita_arricchimento", {"off": "disattivata", "manual": "manuale", "pipeline": "automatica"}[current_mode])
    if "modalita_arricchimento" in preferences:
        classifier.jobs.setdefault("enrichment", ClassifierJobConfig()).mode = {"disattivata": "off", "manuale": "manual", "automatica": "pipeline", "disabled": "off", "automatic": "pipeline"}.get(enr_val, enr_val)
    write_classifier(data, classifier)

    _atomic_yaml(path, data)
    if "avvia_all_accesso" in preferences:
        from rt.services import service_manager as sm
        try:
            sm.sync_start_at_login(start_at_login)
        except Exception:
            pass
    return {
        "soglia_spesa_lezione_usd": preferences.get("soglia_spesa_lezione_usd", cfg.pipeline.lesson_spend_limit_usd),
        "modalita_scaletta": mode,
        "secondi_approvazione": secs,
        "sfondo_gruppi": bg_val,
        "modalita_arricchimento": enr_val,
        "chiusura_x": "esci" if close_canonical == "quit" else "background",
        "avvia_all_accesso": start_at_login,
    }


def save_study_statuses(project_root: Path, payload: dict[str, Any]) -> None:
    path = general_config_path(project_root)
    data = _read_yaml(path)
    ui_data = data.setdefault("ui", {})
    if "stati_studio" in payload and payload["stati_studio"] is not None:
        ui_data["study_statuses"] = [s if isinstance(s, dict) else s.model_dump() for s in payload["stati_studio"]]
    if "ordine_stati_studio" in payload and payload["ordine_stati_studio"] is not None:
        ui_data["study_status_order"] = payload["ordine_stati_studio"]
    _atomic_yaml(path, data)


def save_rewrite(project_root: Path, context_mode: str, parallel_macros: int | None = None) -> None:
    path = general_config_path(project_root)
    data = _read_yaml(path)
    rewrite_data = data.setdefault("rewrite", {})
    rewrite_data["context_mode"] = context_mode
    if parallel_macros is not None:
        rewrite_data["parallel_macros"] = parallel_macros
    _atomic_yaml(path, data)
