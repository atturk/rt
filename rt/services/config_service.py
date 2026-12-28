"""
rt.services.config_service
Lettura, validazione e scrittura atomica della configurazione (config/general.yaml e file
per-job) e dei segreti, usate dalle
impostazioni web. Riusa rt.core.config per la precedenza dei percorsi
e per la validazione.

I segreti passano da set_secret(): se l'archivio cifrato config/secrets.enc esiste (creato da
'rt secrets init', RT4-C2) finiscono lì, altrimenti nel file .env come sempre (chmod 600).
"""
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

import yaml

PathLike = Union[str, Path]


def config_dir(project_root: Optional[PathLike] = None) -> Path:
    """Stessa precedenza di load_config() (rt.core.paths.config_home): RT_DATA_DIR, config/
    nella cwd, cartella dati attiva, poi project_root (o la cartella del codice)."""
    from rt.core.paths import config_home
    return Path(config_home(project_root)) / "config"


def general_config_path(project_root: Optional[PathLike] = None) -> Path:
    return config_dir(project_root) / "general.yaml"


def env_path(project_root: Optional[PathLike] = None) -> Path:
    """Il file .env accanto alla cartella config/ in uso."""
    return config_dir(project_root).parent / ".env"


def job_config_paths(project_root: Optional[PathLike] = None) -> Dict[str, str]:
    """job -> percorso del suo file .yaml (in qualunque sottocartella di config/)."""
    from rt.core.config import find_job_yaml_paths
    return find_job_yaml_paths(str(config_dir(project_root)))


def read_yaml(path: PathLike) -> Dict[str, Any]:
    path = Path(path)
    if not path.exists():
        return {}
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict):
        raise ValueError(f"Configurazione non valida: {path.name}.")
    return data


def write_text_atomic(path: PathLike, content: str, mode: Optional[int] = None) -> None:
    """Scrive un file di testo in modo atomico (file temporaneo nella stessa cartella +
    os.replace), conservando i permessi del file esistente se mode non è indicato."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}-", dir=path.parent)
    try:
        if mode is not None:
            os.fchmod(fd, mode) if hasattr(os, "fchmod") else None
        elif path.exists() and hasattr(os, "fchmod"):
            os.fchmod(fd, path.stat().st_mode & 0o777)
        elif hasattr(os, "fchmod"):
            os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write_yaml_atomic(path: PathLike, data: Dict[str, Any]) -> None:
    write_text_atomic(path, yaml.safe_dump(data, sort_keys=False, allow_unicode=True))


def validate_config() -> List[str]:
    """Carica e valida la configurazione in uso. Ritorna l'elenco degli errori (vuoto se ok)."""
    from pydantic import ValidationError
    from rt.core.config import load_config_strict
    try:
        load_config_strict()
    except ValidationError as exc:
        return [f"{'.'.join(str(p) for p in err['loc'])}: {err['msg']}" for err in exc.errors()]
    except (OSError, ValueError, yaml.YAMLError) as exc:
        return [str(exc)]
    return []


# Le chiavi API e i token sono corti; Windows rifiuta le variabili d'ambiente oltre 32767
# caratteri, e un valore così salvato in .env farebbe fallire ogni lettura successiva.
SECRET_MAX_LENGTH = 4096
ENV_VALUE_MAX_LENGTH = 32000


def validate_secret(secret: str) -> None:
    if not secret or any(char in secret for char in "\r\n\0"):
        raise ValueError("La chiave non può essere vuota o contenere interruzioni di riga.")
    if len(secret) > SECRET_MAX_LENGTH:
        raise ValueError(f"La chiave è troppo lunga (massimo {SECRET_MAX_LENGTH} caratteri).")


def set_env_var(path: PathLike, key: str, value: str, quote: bool = False) -> None:
    """Aggiorna o aggiunge KEY=valore in un file .env preservando le altre righe (e il
    prefisso 'export'), in modo atomico e con permessi 600; aggiorna anche os.environ.
    quote=True scrive il valore come stringa JSON tra virgolette."""
    if len(value) > ENV_VALUE_MAX_LENGTH:
        raise ValueError(f"Valore troppo lungo per {key} (massimo {ENV_VALUE_MAX_LENGTH} caratteri).")
    path = Path(path)
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    encoded = json.dumps(value, ensure_ascii=False) if quote else value
    pattern = re.compile(rf"^\s*(export\s+)?{re.escape(key)}\s*=")
    found = False
    updated = []
    for line in lines:
        m = pattern.match(line)
        if m:
            updated.append(f"{m.group(1) or ''}{key}={encoded}")
            found = True
        else:
            updated.append(line)
    if not found:
        updated.append(f"{key}={encoded}")
    write_text_atomic(path, "\n".join(updated) + "\n", mode=0o600)
    os.environ[key] = value


def set_secret(name: str, value: str, project_root: Optional[PathLike] = None, path: Optional[PathLike] = None,
               quote: bool = True) -> str:
    """Salva un segreto (chiave API, token): nell'archivio cifrato se inizializzato, altrimenti
    nel file .env (path). Restituisce dove è finito: "store" o "env"."""
    from rt.security.secrets import store_path_for_env_file
    from rt.services import secrets_service
    validate_secret(value)
    target_env = Path(path) if path else env_path(project_root)
    store_path = store_path_for_env_file(target_env)
    if store_path.is_file():
        from rt.security.secrets import SecretStoreError
        try:
            secrets_service.set_secret(name, value, path=store_path)
            return "store"
        except SecretStoreError as exc:
            # Archivio che non si apre (chiave master diversa, file rovinato): la chiave non va
            # persa, finisce nel .env non cifrato e le Impostazioni lo segnalano.
            import logging
            logging.getLogger(__name__).warning("Archivio cifrato non leggibile, %s salvato nel .env: %s", name, exc)
    set_env_var(target_env, name, value, quote=quote)
    return "env"


def remove_env_var(path: PathLike, key: str) -> bool:
    """Toglie KEY=... (anche con 'export') da un file .env, preservando le altre righe.
    Restituisce False (senza riscrivere il file) se la variabile non c'era."""
    path = Path(path)
    if not path.is_file():
        return False
    pattern = re.compile(rf"^\s*(export\s+)?{re.escape(key)}\s*=")
    lines = path.read_text(encoding="utf-8").splitlines()
    kept = [line for line in lines if not pattern.match(line)]
    if len(kept) == len(lines):
        return False
    write_text_atomic(path, "\n".join(kept) + ("\n" if kept else ""), mode=0o600)
    return True


def unset_secret(name: str, project_root: Optional[PathLike] = None, path: Optional[PathLike] = None) -> List[str]:
    """Elimina un segreto ovunque RT lo tenga: archivio cifrato (se inizializzato), file .env e
    ambiente del processo, così non torna al prossimo load_env_file(). Restituisce dove c'era
    ("store", "env"); una lista vuota se non era salvato da nessuna parte."""
    from rt.security.secrets import forget_injected, store_path_for_env_file
    from rt.services import secrets_service
    target_env = Path(path) if path else env_path(project_root)
    store_path = store_path_for_env_file(target_env)
    removed: List[str] = []
    if store_path.is_file() and secrets_service.store(store_path).delete(name):
        removed.append("store")
    if remove_env_var(target_env, name):
        removed.append("env")
    os.environ.pop(name, None)
    forget_injected(name)
    return removed
