"""Una configurazione scritta da una RT più nuova non deve impedire l'avvio di una più vecchia."""
import logging


from rt.core.config import _validate_tolerant

TIPO = {"nome": "Caso", "materie": ["Fisiologia"], "cerca": "casi", "chiedi": "domanda"}


def test_valori_sconosciuti_ignorati_con_avviso(caplog):
    data = {"recall": {"custom_types": [dict(TIPO, varianti="in_futuro", campo_nuovo=3), dict(TIPO, nome="Altro")]},
            "sezione_futura": {"x": 1}}
    with caplog.at_level(logging.WARNING):
        cfg = _validate_tolerant(data)
    tipi = cfg.recall.custom_types
    assert [t.nome for t in tipi] == ["Caso", "Altro"]
    assert tipi[0].varianti == "no"
    assert "ignoro valori non riconosciuti" in caplog.text
    assert data["recall"]["custom_types"][0]["varianti"] == "in_futuro"  # i dati letti non cambiano


def test_elemento_senza_campi_obbligatori_tolto():
    cfg = _validate_tolerant({"recall": {"custom_types": [{"nome": "Solo nome"}, dict(TIPO)]}})
    assert [t.nome for t in cfg.recall.custom_types] == ["Caso"]


def test_configurazione_valida_invariata():
    cfg = _validate_tolerant({"recall": {"custom_types": [dict(TIPO, varianti="subito", varianti_numero=3)]}})
    assert cfg.recall.custom_types[0].varianti_numero == 3
