"""Configurazione dell'URL per segnalare bug o proporre funzioni su RT."""
import platform
import urllib.parse

from rt.core import bundle, paths
from rt.core.version import get_current_version, get_update_channel

FEEDBACK_URL = "https://tally.so/r/PR64W1"
SCELTA_BUG = "Segnalare un Bug"
SCELTA_FEATURE = "Feature Request"
SCELTE = {
    "bug": SCELTA_BUG,
    "feature": SCELTA_FEATURE,
}
_MAX_FIELD_LEN = 60


def _clip(value: object) -> str:
    if value is None:
        return ""
    return str(value).strip()[:_MAX_FIELD_LEN]


def _windows_release() -> str:
    rel = (platform.release() or "").strip()
    if rel == "10":
        ver_parts = (platform.version() or "").split(".")
        try:
            if len(ver_parts) >= 3 and int(ver_parts[2]) >= 22000:
                return "11"
        except ValueError:
            pass
    return rel or (platform.version() or "").strip()


def _system_label() -> str:
    sys_name = platform.system()
    machine = (platform.machine() or "").strip()
    if sys_name == "Darwin":
        ver = (platform.mac_ver()[0] or platform.release() or "").strip()
        parts = ["macOS", ver, machine]
    elif sys_name == "Windows":
        parts = ["Windows", _windows_release(), machine]
    else:
        parts = [sys_name, (platform.release() or "").strip(), machine]
    return _clip(" ".join(p for p in parts if p))


def _channel_label() -> str:
    try:
        channel = get_update_channel()
    except Exception:
        return ""
    return "stabile" if channel == "stable" else _clip(channel)


def feedback_url(kind: str = "bug", base: str | None = None) -> str:
    """Restituisce l'URL del modulo con scelta e campi tecnici precompilati (nessun dato personale)."""
    if kind not in SCELTE:
        raise ValueError(f"Tipo di segnalazione non valido: {kind}")

    raw_base = (FEEDBACK_URL if base is None else base).strip()
    if not raw_base:
        return ""

    root = paths.project_root()
    try:
        versione = _clip(get_current_version(root))
    except Exception:
        versione = ""
    try:
        build = _clip(bundle.format_build(bundle.build_info(root)))
    except Exception:
        build = ""

    params = [
        ("scelta", SCELTE[kind]),
        ("versione", versione),
        ("build", build),
        ("sistema", _system_label()),
        ("canale", _channel_label()),
    ]
    parts = urllib.parse.urlsplit(raw_base)
    existing = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    query = urllib.parse.urlencode(existing + params, quote_via=urllib.parse.quote)
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, query, parts.fragment))
