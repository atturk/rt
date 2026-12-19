"""
rt.services.doctor_service
'rt doctor' (RT4-G2): controlla prerequisiti, cartella dati, database, chiave master, web app,
servizi e porta, e per ogni problema dice come sistemarlo. Nessun controllo modifica nulla.
"""
import os
import shutil
import sys
from dataclasses import asdict, dataclass
from typing import Callable, List, Optional

from rt.core import paths

OK, WARN, FAIL = "ok", "warn", "fail"


@dataclass
class Check:
    name: str
    status: str
    message: str
    fix: str = ""

    def as_dict(self) -> dict:
        return asdict(self)


def _safe(name: str, fn: Callable[[], Check]) -> Check:
    try:
        return fn()
    except Exception as exc:  # un controllo rotto non deve fermare gli altri
        return Check(name, FAIL, f"controllo non riuscito: {exc}")


def check_python() -> Check:
    v = sys.version_info
    if v < (3, 11):
        return Check("Python", FAIL, f"Python {v.major}.{v.minor}: serve 3.11 o successivo.",
                     "Aggiorna o reinstalla RT da Impostazioni › Info › Controlla aggiornamenti.")
    venv = os.path.join(paths.project_root(), ".venv")
    if os.path.realpath(sys.prefix) != os.path.realpath(venv) and os.path.isdir(venv):
        return Check("Python", WARN, f"Python {v.major}.{v.minor} fuori dall'ambiente di RT ({sys.prefix}).",
                     "Esci da RT e riaprilo dall'app installata.")
    return Check("Python", OK, f"Python {v.major}.{v.minor}.{v.micro}")


def check_ffmpeg() -> Check:
    from rt.core.media_tools import ffmpeg_path
    if ffmpeg_path():
        return Check("ffmpeg", OK, "installato")
    return Check("ffmpeg", FAIL, "non trovato: serve per audio e trascrizione.",
                 "Reinstalla RT: ffmpeg è incluso nell'app.")


def check_transcription() -> Check:
    from rt.core import components
    from rt.core.config import effective_engine, is_apple_silicon, load_config
    engine = effective_engine(load_config().transcription)
    if engine == "custom":
        return Check("Trascrizione", OK, "server personalizzato (custom)")
    if engine == "parakeet":
        from rt.core import onnx_stt
        if not onnx_stt.available():
            return Check("Trascrizione", FAIL,
                         "Il motore di trascrizione di RT non è installato (pacchetto onnx-asr mancante).",
                         "Reinstalla RT oppure scegli un server personalizzato in Impostazioni.")
        if not onnx_stt.model_ready():
            return Check("Trascrizione", OK,
                         "Il motore di trascrizione di RT si scarica alla prima trascrizione o da Impostazioni → Componenti (~900 MB)")
        return Check("Trascrizione", OK, "Il motore di trascrizione di RT è pronto")
    from rt.pipeline.setup import find_macparakeet_binary
    if find_macparakeet_binary():
        if components._macparakeet_incomplete_download():
            return Check(
                "Trascrizione",
                OK,
                "Il motore di trascrizione di RT si scarica alla prima trascrizione o da Impostazioni → Componenti",
            )
        return Check("Trascrizione", OK, "Il motore di trascrizione di RT è pronto")
    if is_apple_silicon():
        return Check(
            "Trascrizione",
            OK,
            "Il motore di trascrizione di RT si scarica alla prima trascrizione o da Impostazioni → Componenti (~500 MB)",
        )
    return Check("Trascrizione", WARN,
                 "Il motore di trascrizione di RT non è disponibile su questo sistema.",
                 "Reinstalla RT oppure scegli un server personalizzato in Impostazioni.")


def check_data_dir() -> Check:
    active = paths.active_data_dir()
    if not active:
        return Check("Cartella dati", WARN, "installazione con la disposizione 3.x (config nella cartella di RT).",
                     f"Aggiorna RT da Impostazioni › Info › Controlla aggiornamenti: sposta tutto nella cartella dati di RT ({paths.default_data_dir()}), con copia di sicurezza.")
    if not os.access(active, os.W_OK):
        return Check("Cartella dati", FAIL, f"{active} non è scrivibile.", f"Controlla i permessi di {active}.")
    free = shutil.disk_usage(active).free
    if free < 1_000_000_000:
        return Check("Cartella dati", WARN, f"{active}: meno di 1 GB libero ({free // 1_048_576} MB).",
                     "Libera spazio: audio e immagini delle lezioni stanno qui.")
    return Check("Cartella dati", OK, active)


def check_config() -> Check:
    config_dir = paths.config_dir()
    if not os.path.isfile(os.path.join(config_dir, "general.yaml")):
        return Check("Configurazione", FAIL, f"{config_dir}/general.yaml mancante.",
                     "Rilancia il comando di installazione (ricrea la configurazione senza toccare i dati).")
    # Le lezioni stanno nel database: telegram.lessons_root (3.x) non si controlla più qui;
    # le lezioni a cartelle ancora da convertire le segnala check_folder_lessons.
    return Check("Configurazione", OK, f"{config_dir}/general.yaml")


def check_database() -> Check:
    from rt.db.engine import current_database_url, current_revision, get_database, head_revision, sqlite_file
    url = current_database_url()
    if not url:
        return Check("Database", WARN, "disattivato (RT_DATABASE_URL=off): solo per sviluppo.")
    shown = sqlite_file(url) or url.split("@")[-1]
    if sqlite_file(url) and not os.path.isfile(sqlite_file(url)):
        return Check("Database", WARN, f"non ancora creato: {shown}.",
                     "Esci da RT e riaprilo (oppure reinstalla l'app da Impostazioni › Info › Controlla aggiornamenti).")
    db = get_database()
    if db is None:
        return Check("Database", FAIL, f"non si apre: {shown}.",
                     "Esci da RT e riaprilo; se il problema resta, ripristina un backup da Impostazioni › Avanzate › Importa.")
    rev, head = current_revision(db.engine), head_revision()
    if rev != head:
        return Check("Database", FAIL, f"revisione {rev}, attesa {head}.",
                     "Esci da RT e riaprilo per aggiornare il database (oppure controlla Impostazioni › Info › Controlla aggiornamenti).")
    return Check("Database", OK, f"{shown} (revisione {rev})")


def check_media() -> Check:
    from rt.db.engine import get_database
    from rt.services.backup_service import verify_media
    from rt.storage import fs
    db = get_database()
    if db is None:
        return Check("Media", WARN, "database non disponibile: controllo saltato.")
    problems = verify_media(db, fs.media_dir(db))
    if problems:
        return Check("Media", FAIL, f"{len(problems)} file referenziati mancano (es. {problems[0]}).",
                     "Ripristinali da un backup con Impostazioni › Avanzate › Importa.")
    return Check("Media", OK, fs.media_dir(db))


def check_folder_lessons() -> Check:
    """Lezioni ancora nel vecchio formato a cartelle: RT non le mostra finché non si convertono."""
    from rt.core.config import load_config
    from rt.db.engine import get_database
    from rt.storage.migrate import folder_lessons
    db = get_database()
    if db is None:
        return Check("Lezioni a cartelle", WARN, "database non disponibile: controllo saltato.")
    pending = folder_lessons(db, load_config().telegram.lessons_root)
    if pending:
        return Check("Lezioni a cartelle", WARN,
                     f"{len(pending)} lezioni nel vecchio formato a cartelle, non visibili nella web app.",
                     "Esci da RT e riaprilo per convertirle (crea prima un backup), oppure ripristina un backup da Impostazioni › Avanzate › Importa.")
    return Check("Lezioni a cartelle", OK, "nessuna lezione da convertire")


def check_missing_info_lessons() -> Check:
    """Controlla se nel DB ci sono lezioni folder con cartella mancante o senza info.yaml."""
    from sqlalchemy import select
    from rt.db.engine import get_database
    from rt.db.models import Lesson
    from rt.db.session import read_scope
    from rt.storage import fs
    from rt.services.lesson_service import has_info_yaml
    db = get_database()
    if db is None:
        return Check("Lezioni con cartella mancante o senza info.yaml", WARN, "database non disponibile: controllo saltato.")
    broken = []
    with read_scope(db) as session:
        for lesson in session.scalars(select(Lesson)):
            if lesson.storage != fs.STORAGE_DB:
                if not has_info_yaml(lesson.path):
                    broken.append(lesson.path)
    if broken:
        return Check(
            "Lezioni con cartella mancante o senza info.yaml",
            WARN,
            f"{len(broken)} ({', '.join(broken)})",
            fix="Verifica se le cartelle sono state eliminate o spostate.",
        )
    return Check("Lezioni con cartella mancante o senza info.yaml", OK, "0")


def check_secrets() -> Check:
    from rt.security.secrets import (
        KEYRING_SERVICE,
        EncryptedFileSecretStore,
        default_store_path,
        keyring_account_name,
        resolve_master_key,
    )
    from rt.services.secrets_service import env_needs_migration
    store = default_store_path()
    if not store.is_file():
        return Check("Segreti", WARN, "archivio cifrato assente: le chiavi API restano in chiaro in .env.",
                     "Esci da RT e riaprilo, oppure reinserisci le chiavi in Impostazioni › Avanzate.")
    key = resolve_master_key()
    if not key:
        return Check(
            "Segreti",
            FAIL,
            "chiave master non trovata (né portachiavi né RT_MASTER_KEY).",
            f"Reimposta RT_MASTER_KEY o ripristina la voce '{KEYRING_SERVICE}' ({keyring_account_name()}) del portachiavi.",
        )
    EncryptedFileSecretStore(store, master_key=key).get_all()  # solleva se la chiave è sbagliata
    if env_needs_migration(paths.env_file(), os.path.join(paths.config_dir(), "general.yaml")):
        return Check("Segreti", WARN, "ci sono ancora chiavi in chiaro in .env.",
                     "Esci da RT e riaprilo per spostarle nell'archivio cifrato (oppure controlla Impostazioni › Avanzate).")
    return Check("Segreti", OK, f"archivio cifrato {store}, chiave master disponibile")


def check_spa() -> Check:
    from rt.core.paths import find_spa_dir
    found = find_spa_dir()
    if found:
        return Check("Web app", OK, found)
    return Check("Web app", FAIL, "interfaccia web non installata.",
                 "Aggiorna RT da Impostazioni › Info › Controlla aggiornamenti.")


def check_services() -> List[Check]:
    from rt.services import service_manager as sm
    port = sm.api_port()
    out = []
    api_up = sm.api_is_up(port)
    if sm.supported():
        for name in sm.default_services():
            st = sm.status(name)
            label = f"Servizio {name}"
            if not st.installed:
                out.append(Check(label, WARN, "non installato", "Reinstalla l'app da Impostazioni › Info › Controlla aggiornamenti."))
            elif st.running:
                out.append(Check(label, OK, f"attivo (pid {st.pid})" if st.pid else "attivo"))
            else:
                out.append(Check(label, FAIL, "installato ma fermo" + (f" (ultima uscita {st.last_exit})" if st.last_exit else ""),
                                 f"Esci da RT e riaprilo; se il problema resta, controlla i log in {os.path.join(paths.data_dir(), 'logs', name + '.log')}."))
        for path in sm.legacy_agents():
            out.append(Check("Vecchio bot Telegram", WARN, f"servizio ancora installato: {path} "
                             "(il bot non esiste più: Telegram manda solo notifiche).",
                             "Reinstalla o aggiorna RT da Impostazioni › Info › Controlla aggiornamenti per rimuoverlo."))
    if api_up:
        out.append(Check("Porta", OK, f"RT risponde su http://127.0.0.1:{port}"))
    elif sm.port_busy(port):
        out.append(Check("Porta", FAIL, f"la porta {port} è occupata da un altro programma.",
                         "Esci da RT e riaprilo: sceglie da sola un'altra porta libera."))
    else:
        out.append(Check("Porta", OK if not sm.supported() or not sm.installed(["api"]) else WARN,
                         f"porta {port} libera" + (" ma l'API non risponde" if sm.installed(["api"]) else ""),
                         "" if not sm.installed(["api"]) else "Esci da RT e riaprilo per riavviare i servizi."))
    return out


def check_worker() -> Check:
    from rt.db.engine import get_database
    from rt.services.jobs import DbJobQueue
    db = get_database()
    if db is None:
        return Check("Worker", WARN, "database non disponibile: controllo saltato.")
    workers = DbJobQueue(db).live_workers()
    if not workers:
        return Check("Worker", WARN, "nessun worker attivo: i job in coda non partono.",
                     "Esci da RT e riaprilo per farli ripartire.")
    stt = [w for w in workers if (w.get("capabilities") or {}).get("stt") or w.get("capabilities") is None]
    return Check("Worker", OK, f"{len(workers)} attivi" + ("" if stt else ", nessuno trascrive audio"))


def run_checks() -> List[Check]:
    checks = [
        _safe("Python", check_python),
        _safe("ffmpeg", check_ffmpeg),
        _safe("Cartella dati", check_data_dir),
        _safe("Configurazione", check_config),
        _safe("Trascrizione", check_transcription),
        _safe("Database", check_database),
        _safe("Media", check_media),
        _safe("Lezioni a cartelle", check_folder_lessons),
        _safe("Lezioni con cartella mancante o senza info.yaml", check_missing_info_lessons),
        _safe("Segreti", check_secrets),
        _safe("Web app", check_spa),
    ]
    try:
        checks += check_services()
    except Exception as exc:
        checks.append(Check("Servizi", FAIL, f"controllo non riuscito: {exc}"))
    checks.append(_safe("Worker", check_worker))
    return checks


def summary(checks: List[Check]) -> Optional[str]:
    """None se tutto ok, altrimenti il livello peggiore."""
    if any(c.status == FAIL for c in checks):
        return FAIL
    if any(c.status == WARN for c in checks):
        return WARN
    return None
