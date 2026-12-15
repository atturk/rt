"""
rt.services.human_error
Traduce gli errori tecnici e le eccezioni in messaggi comprensibili per l'utente,
mantenendo l'avviso di recupero parziale quando presente.
"""
import json
import re
from typing import Optional

SUFFIX = "Le unità completate sono salvate: Riprova rifà solo quelle mancanti."


_MODEL_WRAPPER_RE = re.compile(
    r"^Errore del modello(?:\s*\([^)]+\))?:\s*"
    r"(?:il modello \S+(?:\s*\(servito da [^)]+\))?|il servizio di IA)\s+"
    r"ha dato errore(?:\s*\([^)]+\))?:\s*",
    re.IGNORECASE,
)


def _clean_internal_terms(msg: str) -> str:
    msg = re.sub(r"\bprovider\b", "servizio di IA", msg, flags=re.IGNORECASE)
    msg = re.sub(r"\broute\b", "configurazione", msg, flags=re.IGNORECASE)
    msg = re.sub(r"\brecall\b", "ripasso", msg, flags=re.IGNORECASE)
    msg = re.sub(r"\bjob\b", "operazione", msg, flags=re.IGNORECASE)
    return msg


def _strip_json_payload(msg: str) -> str:
    """Se il messaggio contiene un blocco JSON grezzo (es. risposta provider), estrae il testo leggibile."""
    idx = msg.find("{")
    if idx == -1:
        return msg
    candidate = msg[idx:]
    try:
        parsed = json.loads(candidate)
    except ValueError:
        return msg
    extracted = None
    if isinstance(parsed, dict):
        err = parsed.get("error", parsed)
        if isinstance(err, dict):
            extracted = err.get("message") or err.get("status")
        elif isinstance(err, str):
            extracted = err
        if not extracted and isinstance(parsed.get("message"), str):
            extracted = parsed["message"]
    if extracted and isinstance(extracted, str) and extracted.strip():
        prefix = msg[:idx].rstrip(" :")
        return f"{prefix}: {extracted.strip()}" if prefix else extracted.strip()
    return msg


def human_error(text: Optional[str]) -> str:
    """Traduce un errore tecnico (da eccezione o log) in un messaggio chiaro per l'utente."""
    if not text:
        return ""

    text = str(text).strip()
    if not text:
        return ""

    has_suffix = SUFFIX in text
    low = text.lower()

    # Download modello Parakeet ONNX fallito (rete assente al primo avvio)
    if "Download del modello" in text and "non riuscito" in text:
        base = (
            "Serve internet la prima volta per scaricare il modello di trascrizione "
            "(circa 900 MB). Riprova quando sei connesso."
        )
    # Punto 1: errore di rete o disconnessione
    elif any(k in text for k in ("network_error", "RemoteDisconnected", "Connection aborted")):
        base = "Connessione al modello interrotta."
    # Punto 2: SetupError trascrizione macparakeet fallita
    elif "macparakeet" in text and "fallita" in text:
        m = re.search(r"fallita per ['\"«](.+?)['\"»]", text)
        if m:
            base = f"Non riesco a leggere l'audio «{m.group(1)}»."
        else:
            base = "Non riesco a leggere l'audio."
    # Punto 3: timeout
    elif "timeout" in low:
        base = "Il modello non ha risposto in tempo."
    # Punto 3b: modello mancante per descrizione/generazione immagini
    elif "image_description" in text and ("non è configurata" in text or "nessuna configurazione" in low):
        from rt.services.errors import MISSING_PHASE_MODEL_MESSAGES
        base = MISSING_PHASE_MODEL_MESSAGES["image_description"]
    elif "Configura il modello Generazione immagini IA" in text or (
        "enrichment_image" in text and ("non è configurata" in text or "nessuna configurazione" in low)
    ):
        from rt.services.errors import MISSING_PHASE_MODEL_MESSAGES
        base = MISSING_PHASE_MODEL_MESSAGES["enrichment_image"]
    # Punto 3c: fase o operazione senza modello/route configurata
    elif (
        "non è configurata (provider o model mancante)" in text
        or "nessuna configurazione di routing trovata" in low
        or "model_not_configured" in low
    ):
        base = (
            "Manca il servizio di IA o il modello per questa operazione: completa la configurazione guidata "
            "o sceglilo in Impostazioni › Modelli."
        )
    # Punto 3d: chiave API mancante o non valida
    elif any(
        k in low
        for k in (
            "(authentication)",
            "api key mancante",
            "invalid api key",
            "incorrect api key",
            "invalid_api_key",
            "api key expired",
            "authentication_error",
            "status 401",
            "http 401",
            "unauthorized",
        )
    ) or re.search(r'(?:"code"|\'code\'|status|http)\s*[:=]?\s*401\b', low) or (
        "user not found" in low and ('"code"' in low or "'code'" in low or "401" in low)
    ):
        base = "La chiave API del servizio di IA manca o non è valida: controllala in Impostazioni › Modelli."
    # Punto 3e: limite di richieste (rate limit)
    elif "(rate_limit)" in low or "rate limit" in low or "status 429" in low:
        base = "Il servizio di IA ha ricevuto troppe richieste: attendi qualche secondo e riprova."
    # Punto 3f: credito insufficiente
    elif any(k in low for k in ("insufficient", "quota", "status 402", "credit balance")):
        base = "Credito insufficiente sul servizio di IA: controlla il tuo account e riprova."
    # Punto 3g: risposta bloccata dai filtri di sicurezza
    elif "(safety)" in low or "content_filter" in low:
        base = "Il modello ha rifiutato la risposta per i filtri di sicurezza. Riprova o cambia modello in Impostazioni › Modelli."
    # Punto 3h: risposta troncata per lunghezza
    elif "(output_limit)" in low or "max_tokens" in low:
        base = "La risposta del modello era troppo lunga ed è stata interrotta. Riprova o usa un modello diverso."
    # Punto 3i: risposta non valida / fuori schema
    elif any(k in low for k in ("(schema)", "non ha risposto con il json richiesto", "non conforme allo schema")):
        base = "Il modello non ha restituito una risposta valida. Riprova o scegli un altro modello in Impostazioni › Modelli."
    # Punto 3j: errore temporaneo del servizio di IA
    elif "(provider_server)" in low or any(k in low for k in ("status 502", "status 503", "status 504", "overloaded")):
        base = "Il servizio di IA è momentaneamente non disponibile. Riprova tra poco."
    # Punto 4: tutto il resto senza prefisso della classe di errore né wrapper tecnici
    else:
        base = text
        while re.match(r"^(?:[A-Za-z0-9_.]*(?:Error|Exception)):\s*", base):
            base = re.sub(r"^(?:[A-Za-z0-9_.]*(?:Error|Exception)):\s*", "", base).strip()
        if _MODEL_WRAPPER_RE.match(base):
            base = _MODEL_WRAPPER_RE.sub("", base).strip()
            base = _clean_internal_terms(_strip_json_payload(base))
        else:
            base = _clean_internal_terms(_strip_json_payload(base))

    if has_suffix and SUFFIX not in base:
        base = base.rstrip()
        if not base.endswith("."):
            base += "."
        base = f"{base} {SUFFIX}"

    return base
