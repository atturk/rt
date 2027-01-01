"""
RT (Rielaborazione Trascrizioni) Package
"""
import os

# onnxruntime manda dati d'uso a Microsoft appena viene importato: si spegne prima di ogni import.
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

__version__ = "2.0.0"
