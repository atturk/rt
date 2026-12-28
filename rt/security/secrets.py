"""
rt.security.secrets
Archivio dei segreti (chiavi API, token Telegram) con cifratura a riposo (RT4-C1).

Porta SecretStore (get, set, delete, list_names) con due implementazioni:
- EnvSecretStore: comportamento storico, sola lettura da os.environ (già popolato da .env).
- EncryptedFileSecretStore: config/secrets.enc, JSON cifrato con Fernet (AES-128-CBC +
  HMAC-SHA256), permessi 600, scrittura atomica. Più chiavi master (separate da virgola, la
  prima è quella attiva) vengono lette con MultiFernet, così la rotazione non perde nulla.
  Una futura DbSecretStore (fase B) implementerà la stessa porta.

Chiave master, in ordine: variabile RT_MASTER_KEY, portachiavi di sistema
(su macOS tramite /usr/bin/security con servizio "rt", voce "master_key_v2";
su Windows/Linux tramite keyring con servizio "rt", voce "master_key"),
altrimenti SecretStoreError con le istruzioni.

Priorità di risoluzione di un segreto: variabile d'ambiente esplicita > store cifrato > .env
(deprecato quando lo store esiste). apply_to_environ() riversa lo store in os.environ senza
scavalcare i valori impostati a mano nell'ambiente: il resto del codice continua a leggere
os.environ come prima. Senza secrets.enc non succede nulla: tutto funziona come oggi.

Nessun valore di un segreto compare in messaggi d'errore, log o repr.
"""
import base64
import hashlib
import json
import logging
import os
import subprocess
import sys
import tempfile
import threading
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Union

logger = logging.getLogger(__name__)

PathLike = Union[str, Path]

MASTER_KEY_ENV = "RT_MASTER_KEY"
SECRETS_FILE_ENV = "RT_SECRETS_FILE"
STORE_INJECTED_ENV = "RT_STORE_INJECTED"
KEYRING_SERVICE = "rt"
KEYRING_USERNAME = "master_key"
KEYRING_USERNAME_V2 = "master_key_v2"
SECURITY_BIN = "/usr/bin/security"
SECRETS_FILENAME = "secrets.enc"
FILE_FORMAT_VERSION = 1

# Segreti che non passano da 'credentials:' in config/general.yaml ma vanno comunque trattati
# come tali (migrazione, redazione).
EXTRA_SECRET_NAMES = ("RT_TELEGRAM_BOT_TOKEN", "RT_STT_API_KEY", "RT_CLOUD_TOKEN", "RT_READONLY_KEY")


class SecretStoreError(Exception):
    """Errore dell'archivio segreti. Il messaggio non contiene mai valori di segreti."""


class SecretStore(ABC):
    """Porta comune a tutte le sorgenti di segreti."""

    read_only: bool = False

    @abstractmethod
    def get(self, name: str) -> Optional[str]:
        ...

    @abstractmethod
    def set(self, name: str, value: str) -> None:
        ...

    @abstractmethod
    def delete(self, name: str) -> bool:
        """Rimuove il segreto; True se esisteva."""

    @abstractmethod
    def list_names(self) -> List[str]:
        ...

    def metadata(self) -> Dict[str, Dict[str, str]]:
        """Metadati non segreti per nome (es. updated_at). Mai i valori."""
        return {name: {} for name in self.list_names()}


class EnvSecretStore(SecretStore):
    """Sola lettura da os.environ (dove load_env_file ha già caricato .env)."""

    read_only = True

    def get(self, name: str) -> Optional[str]:
        val = os.environ.get(name)
        return val.strip() if val and val.strip() else None

    def set(self, name: str, value: str) -> None:
        raise SecretStoreError("EnvSecretStore è in sola lettura: usa 'rt secrets set' o il file .env.")

    def delete(self, name: str) -> bool:
        raise SecretStoreError("EnvSecretStore è in sola lettura.")

    def list_names(self) -> List[str]:
        return sorted(os.environ)


# ---------------------------------------------------------------------------
# Chiave master
# ---------------------------------------------------------------------------

def generate_master_key() -> str:
    from cryptography.fernet import Fernet
    return Fernet.generate_key().decode("ascii")


def _split_keys(raw: str) -> List[str]:
    return [k.strip() for k in raw.split(",") if k.strip()]


def validate_master_key(raw: str) -> List[str]:
    """Controlla il formato (una o più chiavi Fernet separate da virgola) senza mai citarne il valore."""
    keys = _split_keys(raw or "")
    if not keys:
        raise SecretStoreError("Chiave master vuota.")
    for i, key in enumerate(keys, 1):
        try:
            decoded = base64.urlsafe_b64decode(key.encode("ascii"))
        except Exception:
            decoded = b""
        if len(decoded) != 32:
            raise SecretStoreError(
                f"Chiave master non valida (chiave n. {i}): serve una chiave Fernet, "
                "cioè 32 byte in base64 url-safe, come quella generata da 'rt secrets init'."
            )
    return keys


_lock = threading.RLock()
_cached_master_key: Optional[str] = None


def keyring_account_name() -> str:
    return KEYRING_USERNAME_V2 if sys.platform == "darwin" else KEYRING_USERNAME


def invalidate_master_key_cache() -> None:
    """Azzera la cache in memoria della chiave master per il processo corrente."""
    global _cached_master_key
    with _lock:
        _cached_master_key = None


# /usr/bin/security esce con 44 (errSecItemNotFound) solo se la voce non c'è; gli altri codici
# (portachiavi bloccato, sessione senza interfaccia, accesso negato) non dicono che manchi.
MAC_ITEM_NOT_FOUND = 44
_mac_last_missing = False


def _mac_get() -> Optional[str]:
    """Legge la chiave master da Keychain via /usr/bin/security (voce master_key_v2)."""
    global _mac_last_missing
    _mac_last_missing = False
    try:
        res = subprocess.run(
            [SECURITY_BIN, "find-generic-password", "-s", KEYRING_SERVICE, "-a", KEYRING_USERNAME_V2, "-w"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception as exc:
        logger.debug("Portachiavi macOS non disponibile: %s", type(exc).__name__)
        return None
    if res.returncode != 0:
        _mac_last_missing = res.returncode == MAC_ITEM_NOT_FOUND
        return None
    raw = res.stdout.decode("utf-8", errors="replace") if isinstance(res.stdout, bytes) else (res.stdout or "")
    return raw.strip() or None


def _mac_set(value: str) -> None:
    """Salva la chiave master su Keychain via /usr/bin/security -i (mai negli argomenti)."""
    clean = (value or "").strip()
    if not clean or any(ch in clean for ch in ("\n", "\r", "\x00", " ", "\t", '"', "'")):
        raise ValueError("Formato chiave master non valido per il portachiavi.")
    cmd_line = f'add-generic-password -U -s {KEYRING_SERVICE} -a {KEYRING_USERNAME_V2} -l "RT" -w {clean}\n'
    res = subprocess.run(
        [SECURITY_BIN, "-i"],
        input=cmd_line,
        capture_output=True,
        text=True,
        timeout=10,
    )
    # `security -i` può uscire con 0 anche se il comando su stdin fallisce: conta anche
    # stderr e soprattutto la rilettura, così non si cifra mai con una chiave non salvata.
    if res.returncode != 0 or (res.stderr or "").strip():
        raise RuntimeError(f"security exited with code {res.returncode}")
    if _mac_get() != clean:
        raise RuntimeError("chiave master non ritrovata nel portachiavi dopo il salvataggio")


def keyring_get_master_key() -> Optional[str]:
    """Legge la chiave dal portachiavi di sistema; None se manca o non è disponibile."""
    if sys.platform == "darwin":
        val = _mac_get()
        if val:
            return val
        if not _mac_last_missing:
            # La voce nuova c'è ma ora non si legge (es. sessione remota): la vecchia voce può
            # avere una chiave superata e copiarla sopra la nuova renderebbe illeggibili i segreti.
            return None
        try:
            import keyring
            legacy = (keyring.get_password(KEYRING_SERVICE, KEYRING_USERNAME) or "").strip() or None
        except Exception as exc:
            logger.debug("Portachiavi legacy non disponibile: %s", type(exc).__name__)
            return None
        if not legacy:
            return None
        # La vecchia voce non si cancella: la cancellazione farebbe comparire un'altra
        # richiesta del portachiavi, e la voce resta leggibile solo dalla vecchia build.
        try:
            _mac_set(legacy)
            logger.info("chiave master spostata nella nuova voce del portachiavi")
        except Exception as exc:
            logger.debug("Copia nella nuova voce del portachiavi non riuscita: %s", type(exc).__name__)
        return legacy
    try:
        import keyring
        return keyring.get_password(KEYRING_SERVICE, KEYRING_USERNAME) or None
    except Exception as exc:  # nessun backend, portachiavi bloccato, pacchetto assente
        logger.debug("Portachiavi non disponibile: %s", type(exc).__name__)
        return None


def keyring_set_master_key(value: str) -> None:
    try:
        if sys.platform == "darwin":
            _mac_set(value)
        else:
            import keyring
            keyring.set_password(KEYRING_SERVICE, KEYRING_USERNAME, value)
    except Exception as exc:
        raise SecretStoreError(
            f"Impossibile salvare la chiave master nel portachiavi di sistema ({type(exc).__name__}). "
            f"Usa la variabile {MASTER_KEY_ENV}."
        ) from None
    invalidate_master_key_cache()


def resolve_master_key() -> Optional[str]:
    """RT_MASTER_KEY, poi portachiavi (in cache nel processo). None se nessuna delle due è impostata."""
    global _cached_master_key
    env_val = os.environ.get(MASTER_KEY_ENV, "").strip()
    if env_val:
        return env_val
    with _lock:
        if _cached_master_key is not None:
            return _cached_master_key
        val = keyring_get_master_key()
        if val:
            _cached_master_key = val
        return val


def _missing_key_message(path: Path) -> str:
    return (
        f"Trovato l'archivio segreti cifrato {path} ma nessuna chiave master: imposta la variabile "
        f"{MASTER_KEY_ENV} oppure salva la chiave nel portachiavi di sistema (servizio "
        f"'{KEYRING_SERVICE}', voce '{keyring_account_name()}'). Se la chiave è persa, sposta il file "
        "e reinserisci le chiavi con 'rt secrets set'."
    )


# ---------------------------------------------------------------------------
# Archivio cifrato su file
# ---------------------------------------------------------------------------

def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        if hasattr(os, "fchmod"):
            os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        os.chmod(path, 0o600)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class EncryptedFileSecretStore(SecretStore):
    """Segreti in un file JSON cifrato. La chiave master si risolve solo quando serve."""

    def __init__(self, path: PathLike, master_key: Optional[str] = None):
        self.path = Path(path)
        self._master_key = master_key

    def __repr__(self) -> str:
        return f"EncryptedFileSecretStore(path={str(self.path)!r})"

    # -- chiave -----------------------------------------------------------
    def _fernet(self):
        from cryptography.fernet import Fernet, MultiFernet
        raw = self._master_key or resolve_master_key()
        if not raw:
            raise SecretStoreError(_missing_key_message(self.path))
        keys = validate_master_key(raw)
        return MultiFernet([Fernet(k.encode("ascii")) for k in keys])

    # -- lettura/scrittura del file ---------------------------------------
    def exists(self) -> bool:
        return self.path.is_file()

    def _load(self) -> Dict[str, Dict[str, str]]:
        if not self.exists():
            return {}
        from cryptography.fernet import InvalidToken
        try:
            envelope = json.loads(self.path.read_text(encoding="utf-8"))
            token = envelope["token"]
            if envelope.get("version") != FILE_FORMAT_VERSION or not isinstance(token, str):
                raise ValueError
        except Exception:
            raise SecretStoreError(
                f"Archivio segreti {self.path} illeggibile o danneggiato. Ripristina un backup "
                "oppure spostalo e reinserisci le chiavi con 'rt secrets set'."
            ) from None
        fernet = self._fernet()
        try:
            plain = fernet.decrypt(token.encode("ascii"))
        except InvalidToken:
            raise SecretStoreError(
                f"Impossibile decifrare {self.path}: la chiave master non è quella giusta "
                "oppure il file è stato alterato."
            ) from None
        try:
            data = json.loads(plain.decode("utf-8"))
            secrets = data["secrets"]
            if not isinstance(secrets, dict):
                raise ValueError
        except Exception:
            raise SecretStoreError(f"Archivio segreti {self.path} decifrato ma con contenuto non valido.") from None
        return {str(k): dict(v) for k, v in secrets.items() if isinstance(v, dict) and isinstance(v.get("value"), str)}

    def _save(self, secrets: Dict[str, Dict[str, str]], fernet=None) -> None:
        fernet = fernet or self._fernet()
        plain = json.dumps({"secrets": secrets}, sort_keys=True).encode("utf-8")
        token = fernet.encrypt(plain).decode("ascii")
        envelope = {"version": FILE_FORMAT_VERSION, "cipher": "fernet", "token": token}
        _write_atomic(self.path, (json.dumps(envelope, indent=2) + "\n").encode("utf-8"))
        _invalidate_cache()

    def initialize(self) -> None:
        """Crea un archivio vuoto (cifrato con la chiave corrente) se non esiste."""
        if not self.exists():
            self._save({})

    # -- porta SecretStore -------------------------------------------------
    def get(self, name: str) -> Optional[str]:
        entry = self._load().get(name)
        return entry["value"] if entry else None

    def get_all(self) -> Dict[str, str]:
        return {name: entry["value"] for name, entry in self._load().items()}

    def set(self, name: str, value: str) -> None:
        if not name or not name.strip():
            raise SecretStoreError("Nome del segreto vuoto.")
        if value is None or not str(value).strip():
            raise SecretStoreError(f"Valore vuoto per {name}.")
        secrets = self._load()
        secrets[name.strip()] = {"value": str(value).strip(), "updated_at": _now_iso()}
        self._save(secrets)

    def delete(self, name: str) -> bool:
        secrets = self._load()
        if name not in secrets:
            return False
        del secrets[name]
        self._save(secrets)
        return True

    def list_names(self) -> List[str]:
        return sorted(self._load())

    def metadata(self) -> Dict[str, Dict[str, str]]:
        return {name: {"updated_at": entry.get("updated_at", "")} for name, entry in sorted(self._load().items())}

    def rotate(self, new_key: str) -> None:
        """Ricifra con new_key. La chiave attuale deve essere ancora risolvibile."""
        from cryptography.fernet import Fernet, MultiFernet
        new_keys = validate_master_key(new_key)
        secrets = self._load()  # con la chiave vecchia
        self._save(secrets, fernet=MultiFernet([Fernet(k.encode("ascii")) for k in new_keys]))
        self._master_key = new_key


# ---------------------------------------------------------------------------
# Posizione dell'archivio e integrazione con os.environ
# ---------------------------------------------------------------------------

def default_store_path(project_root: Optional[PathLike] = None) -> Path:
    """RT_SECRETS_FILE, altrimenti secrets.enc nella cartella config/ in uso (stessa precedenza
    di load_config, vedi rt.core.paths.config_home)."""
    explicit = os.environ.get(SECRETS_FILE_ENV, "").strip()
    if explicit:
        return Path(explicit).expanduser()
    from rt.core.paths import config_dir
    return Path(config_dir(os.fspath(project_root) if project_root is not None else None)) / SECRETS_FILENAME


def store_path_for_env_file(env_file: PathLike) -> Path:
    """Archivio che accompagna un file .env: <cartella del .env>/config/secrets.enc
    (RT_SECRETS_FILE ha sempre la precedenza)."""
    explicit = os.environ.get(SECRETS_FILE_ENV, "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return Path(env_file).parent / "config" / SECRETS_FILENAME


def is_initialized(project_root: Optional[PathLike] = None) -> bool:
    return default_store_path(project_root).is_file()


_cache: Dict[str, object] = {}          # path -> ((mtime_ns, size, sha256), {name: value})
_injected: Dict[str, str] = {}          # nomi messi in os.environ dallo store
_seeded_from_env: bool = False
_warned: set = set()


def _sync_injected_env() -> None:
    """Propaga ai processi figli l'elenco dei segreti gestiti dallo store."""
    if _injected:
        os.environ[STORE_INJECTED_ENV] = ",".join(sorted(_injected))
    else:
        os.environ.pop(STORE_INJECTED_ENV, None)


def _seed_injected_from_env() -> None:
    """All'avvio di un figlio, riconosce i nomi ereditati dal padre che arrivano dallo store."""
    global _seeded_from_env
    if _seeded_from_env:
        return
    _seeded_from_env = True
    raw = os.environ.get(STORE_INJECTED_ENV, "")
    for part in raw.split(","):
        name = part.strip()
        if name and name in os.environ and name not in _injected:
            _injected[name] = os.environ[name]


def _invalidate_cache() -> None:
    with _lock:
        _cache.clear()


def _read_cached(store: EncryptedFileSecretStore) -> Dict[str, str]:
    raw = store.path.read_bytes()
    st = store.path.stat()
    stamp = (st.st_mtime_ns, st.st_size, hashlib.sha256(raw).digest())
    key = str(store.path.resolve())
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] == stamp:
            if isinstance(hit[1], SecretStoreError):
                raise hit[1]
            return hit[1]
    try:
        values = store.get_all()
    except SecretStoreError as exc:
        # Anche il fallimento resta in memoria: chi chiede lo stato non rilegge il portachiavi.
        with _lock:
            _cache[key] = (stamp, exc)
        raise
    with _lock:
        _cache[key] = (stamp, values)
    return values


def store_unreadable(project_root: Optional[PathLike] = None) -> bool:
    """True se secrets.enc c'è ma non si apre (chiave master diversa o file rovinato)."""
    path = default_store_path(project_root)
    if not path.is_file():
        return False
    try:
        _read_cached(EncryptedFileSecretStore(path))
    except SecretStoreError:
        return True
    except OSError:
        return False
    return False


def _warn_once(key: str, message: str) -> None:
    with _lock:
        if key in _warned:
            return
        _warned.add(key)
    logger.warning(message)


def apply_to_environ(dotenv_values: Optional[Dict[str, Optional[str]]] = None,
                     project_root: Optional[PathLike] = None) -> None:
    """Riversa i segreti dello store cifrato in os.environ.

    Un nome viene scritto solo se in os.environ manca, oppure contiene il valore arrivato da
    .env, oppure quello già messo dallo store: così una variabile esportata a mano vince sempre
    (priorità: ambiente esplicito > store > .env). Senza secrets.enc non fa nulla. Se il file
    esiste ma non si può leggere, avvisa una volta e lascia l'ambiente com'è (.env resta attivo).
    """
    path = default_store_path(project_root)
    if not path.is_file():
        return
    try:
        values = _read_cached(EncryptedFileSecretStore(path))
    except SecretStoreError as exc:
        _warn_once(f"load:{path}", f"Segreti cifrati non caricati: {exc}")
        return
    dotenv_values = dotenv_values or {}
    with _lock:
        _seed_injected_from_env()
        for name, value in values.items():
            current = os.environ.get(name)
            if current is None or current == dotenv_values.get(name) or current == _injected.get(name):
                os.environ[name] = value
                _injected[name] = value
        for name in list(_injected):
            if name not in values and os.environ.get(name) == _injected[name]:
                fallback = dotenv_values.get(name)
                if fallback is not None:
                    os.environ[name] = fallback
                else:
                    os.environ.pop(name, None)
                _injected.pop(name, None)
        _sync_injected_env()
        for name, value in dotenv_values.items():
            if value and name not in values and _is_known_secret_name(name) and os.environ.get(name) == value:
                _warn_once(
                    f"dotenv:{name}",
                    f"{name} è ancora in chiaro nel file .env: spostalo nell'archivio cifrato con "
                    "'rt secrets migrate'.",
                )


def _is_known_secret_name(name: str) -> bool:
    if name in EXTRA_SECRET_NAMES:
        return True
    try:
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        return name in GLOBAL_CREDENTIALS.registered_env_vars()
    except Exception:
        return False


def record_injected(name: str, value: str) -> None:
    """Registra un segreto scritto nello store in questo processo e lo propaga ai figli."""
    with _lock:
        _seed_injected_from_env()
        _injected[name] = value
        _sync_injected_env()


def injected_secret_values() -> List[str]:
    """Valori caricati dallo store cifrato, per la redazione in sanitize_secrets."""
    with _lock:
        _seed_injected_from_env()
        return list(_injected.values())


def source_of(name: str) -> str:
    """'store' se il valore corrente di os.environ[name] viene dallo store, altrimenti 'env'."""
    with _lock:
        _seed_injected_from_env()
        injected = _injected.get(name)
    if injected is not None and os.environ.get(name) == injected:
        return "store"
    return "env" if name in os.environ else "missing"


def forget_injected(name: str) -> None:
    """Dopo l'eliminazione di un segreto: il valore non va più redatto né riapplicato."""
    with _lock:
        _seed_injected_from_env()
        _injected.pop(name, None)
        _cache.clear()
        _sync_injected_env()


def _reset_for_tests() -> None:
    global _cached_master_key, _seeded_from_env
    with _lock:
        _cache.clear()
        _injected.clear()
        _seeded_from_env = False
        _warned.clear()
        _cached_master_key = None
        os.environ.pop(STORE_INJECTED_ENV, None)
