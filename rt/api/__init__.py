"""
rt.api
API REST di RT 4.0 (FastAPI, router versionati sotto /api/v1, eventi live con SSE).
Usa solo il service layer (rt/services) e i repository del DB (rt/db): nessuna logica di
dominio vive qui. Avvio: 'rt api' (loopback per default). Documentazione interattiva su
/docs, schema su /openapi.json (copia in docs/openapi.json, scripts/export_openapi.py).
"""
def __getattr__(name: str):
    if name == "create_app":
        from rt.api.app import create_app
        return create_app
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
