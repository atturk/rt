import json
from pathlib import Path
from types import SimpleNamespace
import yaml

from rt.recall.migration import (
    LEGACY_ESERCIZIO_CHIEDI,
    OLD_CASO_CERCA,
    OLD_CASO_CHIEDI,
    OLD_ESERCIZIO_CERCA,
    OLD_ESERCIZIO_CHIEDI,
    OLD_QUERY_SQL_CHIEDI,
    current_esercizio_chiedi,
    migrate_custom_types,
    migrate_exercise_prompt,
)
from rt.llm.prompts import (
    CUSTOM_TYPE_RULES,
    CUSTOM_TYPE_RULES_SOLUTION,
    CUSTOM_TYPE_RULES_STRICT,
    CUSTOM_TYPE_RULES_TEXT,
    RECALL_TEXT_VARIANT_SYSTEM_PROMPT,
    RECALL_VARIANT_SYSTEM_PROMPT,
)
from rt.pipeline.recall_special import system_for


def test_exercise_template_prompt_and_system_for_fixed_rules():
    templates = json.loads((Path("rt/recall/question_type_templates.json")).read_text(encoding="utf-8"))
    by_id = {t["id"]: t for t in templates}
    esercizio = by_id["esercizio"]
    caso = by_id["caso-clinico"]

    assert "Proponi un esercizio come quelli svolti a lezione" in esercizio["chiedi"]
    assert "OUTPUT JSON RICHIESTO" not in esercizio["chiedi"]
    assert esercizio["varianti"] == "dopo" and esercizio["varianti_numero"] == 1
    assert "Proponi un caso clinico che verifichi il ragionamento" in caso["chiedi"]
    assert "OUTPUT JSON RICHIESTO" not in caso["chiedi"]
    assert caso["varianti"] == "subito" and caso["varianti_numero"] == 3
    for slug in ("query-sql", "codice", "timeline-di-eventi", "classificazione", "dimostrazione"):
        assert by_id[slug]["varianti"] == "no"

    sys_strict = system_for(SimpleNamespace(chiedi=esercizio["chiedi"], anche_adatti=False, correzione="soluzione"))
    assert CUSTOM_TYPE_RULES in sys_strict
    assert CUSTOM_TYPE_RULES_STRICT in sys_strict
    assert CUSTOM_TYPE_RULES_SOLUTION in sys_strict
    assert CUSTOM_TYPE_RULES_TEXT not in sys_strict
    assert "OUTPUT JSON RICHIESTO" in sys_strict

    sys_text = system_for(SimpleNamespace(chiedi=caso["chiedi"], anche_adatti=True, correzione="testo"))
    assert CUSTOM_TYPE_RULES in sys_text
    assert CUSTOM_TYPE_RULES_STRICT not in sys_text
    assert CUSTOM_TYPE_RULES_TEXT in sys_text
    assert CUSTOM_TYPE_RULES_SOLUTION not in sys_text

    # La parte fissa non è editabile nel registro prompt.
    from rt.services.prompt_settings import PROMPTS
    assert not any("CUSTOM_TYPE" in k for k in PROMPTS)


def test_variant_prompts_rule():
    for prompt in (RECALL_VARIANT_SYSTEM_PROMPT, RECALL_TEXT_VARIANT_SYSTEM_PROMPT):
        assert "La traccia riporta solo la situazione, i dati necessari e che cosa determinare" in prompt
        assert "non indica il metodo, le formule o i passaggi da usare" in prompt
        assert "non suggerisce come impostare il problema" in prompt


def test_exercise_prompt_migration(tmp_path):
    templates = json.loads((Path("rt/recall/question_type_templates.json")).read_text(encoding="utf-8"))
    by_id = {t["id"]: t for t in templates}
    config_file = tmp_path / "general.yaml"

    # 1. Tipi uguali ai vecchi (legacy + predefiniti + cerca + varianti bool) -> nuovi
    old_data = {
        "recall": {
            "custom_types": [
                {"id": "esercizio", "nome": "Esercizio", "chiedi": LEGACY_ESERCIZIO_CHIEDI, "cerca": OLD_ESERCIZIO_CERCA, "varianti": True},
                {"id": "esercizio-copy", "nome": "Es2", "chiedi": OLD_ESERCIZIO_CHIEDI, "cerca": "Altro", "varianti": False},
                {"id": "caso-clinico", "nome": "Caso", "chiedi": OLD_CASO_CHIEDI, "cerca": OLD_CASO_CERCA, "varianti": True},
                {"id": "query-sql", "nome": "SQL", "chiedi": OLD_QUERY_SQL_CHIEDI},
                {
                    "id": "custom-with-block",
                    "nome": "Mio con blocco",
                    "chiedi": "Istruzioni mie personalizzate.\n\nOUTPUT JSON RICHIESTO (conforme a Foo):\n{\"items\": []}\nScrivi in italiano accademico.",
                    "varianti": True,
                },
                {
                    "id": "custom-with-tail-only",
                    "nome": "Mio troncato",
                    "chiedi": "Prima riga mia.\nOUTPUT JSON RICHIESTO (foo): {\"items\": []}",
                },
                {"id": "altro", "nome": "Altro", "chiedi": "Testo generico"},
            ]
        }
    }
    config_file.write_text(yaml.safe_dump(old_data), encoding="utf-8")

    res = migrate_exercise_prompt(config_file, old_data)
    items = {t["id"]: t for t in res["recall"]["custom_types"]}
    assert items["esercizio"]["chiedi"] == current_esercizio_chiedi()
    assert items["esercizio"]["cerca"] == by_id["esercizio"]["cerca"]
    assert items["esercizio"]["varianti"] == "dopo" and items["esercizio"]["varianti_numero"] == 1
    assert items["esercizio-copy"]["chiedi"] == current_esercizio_chiedi()
    assert items["esercizio-copy"]["varianti"] == "no"
    assert items["caso-clinico"]["chiedi"] == by_id["caso-clinico"]["chiedi"]
    assert items["caso-clinico"]["cerca"] == by_id["caso-clinico"]["cerca"]
    assert items["caso-clinico"]["varianti"] == "subito" and items["caso-clinico"]["varianti_numero"] == 3
    assert items["query-sql"]["chiedi"] == by_id["query-sql"]["chiedi"]
    assert items["custom-with-block"]["chiedi"] == "Istruzioni mie personalizzate."
    assert items["custom-with-block"]["varianti"] == "dopo" and items["custom-with-block"]["varianti_numero"] == 1
    assert items["custom-with-tail-only"]["chiedi"] == "Prima riga mia."
    assert items["altro"]["chiedi"] == "Testo generico"

    # Verifica persistenza su file
    saved = yaml.safe_load(config_file.read_text(encoding="utf-8"))
    assert saved["recall"]["custom_types"][0]["chiedi"] == current_esercizio_chiedi()

    # 2. Seconda esecuzione -> idempotente, nessun cambiamento né riscrittura
    mtime_before = config_file.stat().st_mtime_ns
    res2 = migrate_custom_types(config_file, saved)
    assert res2 == saved
    assert config_file.stat().st_mtime_ns == mtime_before

    # 3. Tipo senza blocco modificato a mano -> resta uguale senza scrivere file
    custom_text = "Testo personalizzato dall'utente per l'esercizio."
    user_modified_data = {
        "recall": {
            "custom_types": [
                {"id": "esercizio", "nome": "Esercizio", "chiedi": custom_text, "varianti": "no"},
            ]
        }
    }
    config_file.write_text(yaml.safe_dump(user_modified_data), encoding="utf-8")
    mtime_custom = config_file.stat().st_mtime_ns
    res3 = migrate_custom_types(config_file, user_modified_data)
    assert res3["recall"]["custom_types"][0]["chiedi"] == custom_text
    assert config_file.stat().st_mtime_ns == mtime_custom
