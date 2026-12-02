"""
rt.services.human_error
Traduce gli errori tecnici e le eccezioni in messaggi comprensibili per l'utente,
mantenendo l'avviso di recupero parziale quando presente.
"""
import re
from typing import Optional

SUFFIX = "Le unità completate sono salvate: Riprova rifà solo quelle mancanti."


def human_error(text: Optional[str]) -> str:
    """Traduce un errore tecnico (da eccezione o log) in un messaggio chiaro per l'utente."""
    if not text:
        return ""

    text = str(text).strip()
    if not text:
        return ""

    has_suffix = SUFFIX in text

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
    elif "timeout" in text.lower():
        base = "Il modello non ha risposto in tempo."
    # Punto 3b: modello mancante per descrizione/generazione immagini
    elif "image_description" in text and ("non è configurata" in text or "nessuna configurazione" in text.lower()):
        from rt.services.errors import MISSING_PHASE_MODEL_MESSAGES
        base = MISSING_PHASE_MODEL_MESSAGES["image_description"]
    elif "Configura il modello Generazione immagini IA" in text or (
        "enrichment_image" in text and ("non è configurata" in text or "nessuna configurazione" in text.lower())
    ):
        from rt.services.errors import MISSING_PHASE_MODEL_MESSAGES
        base = MISSING_PHASE_MODEL_MESSAGES["enrichment_image"]
    # Punto 3c: fase principale senza modello (es. dopo «Configura dopo» nella configurazione guidata)
    elif "non è configurata (provider o model mancante)" in text:
        base = (
            "Manca il modello per questa fase: completa la configurazione guidata "
            "o sceglilo in Impostazioni › Modelli. Poi usa Riprova."
        )
    # Punto 4: tutto il resto senza prefisso della classe di errore
    else:
        base = text
        while re.match(r"^(?:[A-Za-z0-9_.]*(?:Error|Exception)):\s*", base):
            base = re.sub(r"^(?:[A-Za-z0-9_.]*(?:Error|Exception)):\s*", "", base).strip()

    if has_suffix and SUFFIX not in base:
        base = base.rstrip()
        if not base.endswith("."):
            base += "."
        base = f"{base} {SUFFIX}"

    return base
