"""
rt.core.state
Macchina a stati deterministica per il ciclo di vita della lezione.
Mantiene allineati `info.yaml` e `manifest.json`.
"""

from enum import Enum
from typing import Dict, Any, Optional
import os
import re
from rt.storage import fs


class WorkflowState(str, Enum):
    METADATA_ONLY = "metadata_only"
    SETUP_COMPLETED = "setup_completato"
    PREPARED = "preparato"
    OUTLINE_VALIDATED = "outline_validata"
    DRAFT_VALIDATED = "draft_validato"
    REVIEW_READY = "revisione_completata"
    HUMAN_REVIEW_REQUIRED = "in_attesa_revisione_umana"
    READY_TO_BUILD = "pronto_per_build"
    COMPLETED = "completato"
    FAILED = "fallito"


# Mappa di transizioni consentite: stato_corrente -> set di stati successivi ammissibili
VALID_TRANSITIONS = {
    WorkflowState.METADATA_ONLY: {WorkflowState.SETUP_COMPLETED, WorkflowState.PREPARED, WorkflowState.FAILED},
    WorkflowState.SETUP_COMPLETED: {WorkflowState.PREPARED, WorkflowState.FAILED},
    WorkflowState.PREPARED: {WorkflowState.OUTLINE_VALIDATED, WorkflowState.PREPARED, WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.READY_TO_BUILD, WorkflowState.FAILED},
    WorkflowState.OUTLINE_VALIDATED: {WorkflowState.DRAFT_VALIDATED, WorkflowState.OUTLINE_VALIDATED, WorkflowState.FAILED},
    WorkflowState.DRAFT_VALIDATED: {WorkflowState.REVIEW_READY, WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.READY_TO_BUILD, WorkflowState.COMPLETED, WorkflowState.FAILED},
    WorkflowState.REVIEW_READY: {WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.READY_TO_BUILD, WorkflowState.COMPLETED, WorkflowState.FAILED},
    WorkflowState.HUMAN_REVIEW_REQUIRED: {WorkflowState.READY_TO_BUILD, WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.COMPLETED, WorkflowState.FAILED},
    WorkflowState.READY_TO_BUILD: {WorkflowState.COMPLETED, WorkflowState.REVIEW_READY, WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.READY_TO_BUILD, WorkflowState.FAILED},
    WorkflowState.COMPLETED: {WorkflowState.COMPLETED, WorkflowState.PREPARED, WorkflowState.REVIEW_READY, WorkflowState.HUMAN_REVIEW_REQUIRED, WorkflowState.READY_TO_BUILD},
    WorkflowState.FAILED: set(WorkflowState),
}



def read_info_yaml(yaml_path: str) -> Dict[str, str]:
    """Legge info.yaml e restituisce un dizionario di stringhe (supporta valori multiriga YAML)."""
    if not fs.exists(yaml_path):
        raise FileNotFoundError(f"info.yaml non trovato in '{yaml_path}'")

    with fs.open(yaml_path, "r", encoding="utf-8") as f:
        raw = f.read()

    import yaml
    try:
        loaded = yaml.load(raw, Loader=yaml.BaseLoader)
        if isinstance(loaded, dict):
            return {
                str(k): ("" if v is None else str(v))
                for k, v in loaded.items()
            }
        if loaded is None:
            return {}
    except yaml.YAMLError:
        pass

    data: Dict[str, str] = {}
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or stripped.startswith("-"):
            continue
        if ":" in stripped:
            k, v = stripped.split(":", 1)
            value = v.strip()
            if value.startswith("'") and value.endswith("'"):
                value = value[1:-1].replace("''", "'")
            elif value.startswith('"') and value.endswith('"'):
                value = value[1:-1]
            data[k.strip()] = value
    return data


def format_yaml_value(value: Any) -> str:
    """Formatta in modo sicuro un valore per info.yaml."""
    import json
    s = str(value)
    if not s:
        return "''"
    if "\n" in s or "\r" in s or "\t" in s:
        return json.dumps(s, ensure_ascii=False)
    if re.match(r"^[a-zA-Z0-9_-]+$", s):
        return s
    escaped = s.replace("'", "''")
    return f"'{escaped}'"


def update_info_yaml(yaml_path: str, updates: Dict[str, Any]) -> None:
    """Aggiorna le chiavi specificate in info.yaml in modo atomico preservando commenti e ordine.
    Un valore None rimuove la chiave."""
    if not fs.exists(yaml_path):
        raise FileNotFoundError(f"info.yaml non trovato in '{yaml_path}'")

    with fs.open(yaml_path, "r", encoding="utf-8") as f:
        lines = f.readlines()

    updated_keys = set()
    new_lines = []
    i = 0
    while i < len(lines):
        line = lines[i]
        is_top_key = bool(line) and not line[0].isspace() and not line.startswith("#") and not line.startswith("-") and ":" in line
        if is_top_key:
            key = line.split(":", 1)[0].strip()
            if key in updates:
                updated_keys.add(key)
                if updates[key] is not None:
                    formatted = format_yaml_value(updates[key])
                    new_lines.append(f"{key}: {formatted}\n")
                # Salta eventuali righe continuazione (blocchi multiriga indentati)
                i += 1
                while i < len(lines):
                    nxt = lines[i]
                    if nxt.strip() == "":
                        # Salta righe vuote solo se seguite da continuazione indentata
                        j = i + 1
                        while j < len(lines) and lines[j].strip() == "":
                            j += 1
                        if j < len(lines) and lines[j][0].isspace():
                            i += 1
                            continue
                        break
                    if nxt[0].isspace():
                        i += 1
                        continue
                    break
                continue
        new_lines.append(line)
        i += 1

    for k, v in updates.items():
        if k not in updated_keys and v is not None:
            formatted = format_yaml_value(v)
            new_lines.append(f"{k}: {formatted}\n")
    
    # Scrittura atomica
    tmp_path = yaml_path + ".tmp"
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        f.writelines(new_lines)
    fs.replace(tmp_path, yaml_path)

    from rt.db.sync import dual_write_lesson, lesson_dir_of_state_file
    dual_write_lesson(lesson_dir_of_state_file(yaml_path))


def get_current_state(yaml_path: str) -> Optional[WorkflowState]:
    """Legge lo stato corrente del workflow da info.yaml."""
    if not fs.exists(yaml_path):
        return None
    info = read_info_yaml(yaml_path)
    current_raw = info.get("fase_corrente", "") or info.get("stato", "")
    for state in WorkflowState:
        if state.value == current_raw or state.name.lower() == current_raw.lower():
            return state
    return None


def transition_to(yaml_path: str, new_state: WorkflowState, allow_force: bool = False) -> None:
    """
    Effettua la transizione verso il nuovo stato.
    Lancia ValueError se la transizione non è valida e allow_force è False.
    """
    info = read_info_yaml(yaml_path)
    current_raw = info.get("fase_corrente", "") or info.get("stato", "")
    
    # Mappa stati legacy a stati nuovi se applicabile
    current_state: Optional[WorkflowState] = None
    for state in WorkflowState:
        if state.value == current_raw or state.name.lower() == current_raw.lower():
            current_state = state
            break
    
    # Se lo stato attuale è legacy (es. 'pronto_per_rielaborazione'), trattalo come SETUP_COMPLETED
    if not current_state:
        if current_raw in ("pronto_per_rielaborazione", "fase_2_rielaborazione"):
            current_state = WorkflowState.SETUP_COMPLETED
        else:
            current_state = WorkflowState.SETUP_COMPLETED
    
    if current_state == new_state:
        update_info_yaml(yaml_path, {
            "fase_corrente": new_state.value,
            "stato": new_state.value
        })
        return

    if not allow_force and current_state in VALID_TRANSITIONS:
        allowed = VALID_TRANSITIONS[current_state]
        if new_state not in allowed:
            raise ValueError(f"Transizione di stato non consentita: da '{current_state.value}' a '{new_state.value}'")
    
    update_info_yaml(yaml_path, {
        "fase_corrente": new_state.value,
        "stato": new_state.value
    })


def compute_effective_workflow_state(lesson_dir: str) -> Optional[WorkflowState]:
    """
    Valuta e calcola dinamicamente lo stato effettivo e veritiero del workflow
    in base alla freschezza reale degli artefatti, alle dipendenze a monte e
    alle decisioni del Decision Ledger.
    
    Invariante fondamentale:
    WorkflowState.COMPLETED è vero SOLO se prepare, outline e rewrite sono VALID e build è
    VALID. Per i documenti automatici occorrono inoltre verifica VALID e nessuna issue
    pendente. Il build esplicito da CLI è la conferma dell'utente ("l'anteprima diventa il documento finale"):
    una review STALE/PARTIAL o con issue pendenti non lo blocca e, una volta confermato,
    non fa retrocedere lo stato (resta un avviso, vedi build_warnings).

    Senza un build aggiornato lo stato si ferma alla prima cosa da fare:
    - review generata ma STALE/INVALID/PARTIAL -> DRAFT_VALIDATED (MISSING è ammessa:
      la review è opzionale);
    - issue ancora da decidere -> HUMAN_REVIEW_REQUIRED;
    - altrimenti READY_TO_BUILD.
    
    Se una fase a monte è STALE o INVALID, lo stato retrocede coerentemente
    alla prima fase che richiede attenzione.
    """
    from rt.core.lesson_paths import lesson_path
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    if not fs.isfile(yaml_path):
        return None

    info = read_info_yaml(yaml_path)
    current_raw = info.get("fase_corrente", "") or info.get("stato", "")
    if current_raw == WorkflowState.METADATA_ONLY.value:
        return WorkflowState.METADATA_ONLY
    if current_raw == WorkflowState.FAILED.value:
        return WorkflowState.FAILED

    from rt.core.idempotency import check_phase_status, PhaseStatus
    from rt.pipeline.ledger import load_ledger
    from rt.pipeline.review import load_science_issues

    # 1. Prepare
    st_prep, _ = check_phase_status(lesson_dir, "prepare")
    if st_prep != PhaseStatus.VALID:
        return WorkflowState.SETUP_COMPLETED

    # 2. Outline
    st_out, _ = check_phase_status(lesson_dir, "outline")
    if st_out != PhaseStatus.VALID:
        return WorkflowState.PREPARED

    # 3. Rewrite
    st_rew, _ = check_phase_status(lesson_dir, "rewrite")
    if st_rew != PhaseStatus.VALID:
        return WorkflowState.OUTLINE_VALIDATED

    # 4. Documento confermato: completato anche con avvisi della revisione.
    st_bld, _ = check_phase_status(lesson_dir, "build")
    if st_bld == PhaseStatus.VALID:
        from rt.core.manifest import load_manifest
        manifest = load_manifest(lesson_dir)
        automatic = bool(manifest and manifest.phase_records.get("build", {}).get("automatic_documents"))
        if not automatic:
            return WorkflowState.COMPLETED
        # Il documento automatico riflette il testo anche durante una verifica incompleta.
        st_rev, _ = check_phase_status(lesson_dir, "review")
        from rt.services.review_service import is_review_complete
        if st_rev == PhaseStatus.VALID and is_review_complete(lesson_dir):
            return WorkflowState.COMPLETED

    # 5. Review — opzionale: MISSING non blocca il completamento; solo STALE/INVALID retrocede lo stato.
    st_rev, _ = check_phase_status(lesson_dir, "review")
    if st_rev not in (PhaseStatus.VALID, PhaseStatus.MISSING):
        return WorkflowState.DRAFT_VALIDATED

    # 6. Verifica Decisioni Umane (Science Issues)
    ledger = load_ledger(lesson_dir)
    decided_ids = {d.issue_id for d in ledger.decisions}
    sci_issues = load_science_issues(lesson_dir)

    pending_sci = [
        iss for iss in sci_issues
        if iss.id not in decided_ids
    ]

    if pending_sci:
        return WorkflowState.HUMAN_REVIEW_REQUIRED

    return WorkflowState.READY_TO_BUILD


