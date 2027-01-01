"""
rt.services.backup_service
'rt backup' e 'rt restore' (RT4-G1). Il backup è l'unica copia completa dei dati: dalla fase
L le lezioni vivono nel database (testi) e in media/ (audio e immagini), non più in cartelle
da copiare a mano.

Una cartella di backup (default <cartella dati>/backups, meglio un disco esterno con --dest):

    <dest>/media-store/<aa>/<sha256>     contenuto dei media, uno per hash: i backup
                                         successivi copiano solo i file nuovi (incrementale)
    <dest>/rt-backup-<data>/
        manifest.json                     versione, data, elenco media (percorso → hash)
        rt.db | rt.pgdump                 DB (API di backup di SQLite, copia coerente anche
                                          con RT in funzione; pg_dump per Postgres)
        config/                           YAML e secrets.enc (cifrato)
        env                               il file .env
        telegram-state/                   stato del bot (se c'è)

La chiave master che decifra secrets.enc NON è nel backup (sta nel portachiavi o in
RT_MASTER_KEY): va salvata a parte, altrimenti dopo un ripristino chiavi e token sono persi.
"""
import hashlib
import json
import os
import shutil
import subprocess
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from rt.core import paths

BACKUP_PREFIX = "rt-backup-"
MANIFEST = "manifest.json"
STORE = "media-store"
FORMAT = 1
MAX_SNAPSHOT_BACKUPS = 5
MAX_DB_BACKUPS = 3
BACKUP_RETENTION_DAYS = 30


class BackupError(RuntimeError):
    pass


@dataclass
class BackupResult:
    path: str
    media_total: int = 0
    media_copied: int = 0
    bytes_copied: int = 0
    missing: List[str] = field(default_factory=list)
    folder_lessons: List[str] = field(default_factory=list)
    master_key_warning: Optional[str] = None


def default_dest() -> str:
    return os.environ.get("RT_BACKUP_DIR") or os.path.join(paths.data_dir(), "backups")


def sha256_file(path: str, *, on_chunk: Optional[Callable[[int], None]] = None) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
            if on_chunk:
                on_chunk(len(chunk))
    return h.hexdigest()


def _store_path(dest: str, sha: str) -> str:
    return os.path.join(dest, STORE, sha[:2], sha)


def _copy_atomic(src: str, dst: str, link: bool = False) -> None:
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + ".part"
    if os.path.exists(tmp):
        os.remove(tmp)
    if link:
        # Snapshot di passaggio (Esporta tutto): un hardlink non occupa altro spazio.
        try:
            os.link(src, tmp)
            os.replace(tmp, dst)
            return
        except OSError:
            pass
    shutil.copyfile(src, tmp)
    os.replace(tmp, dst)


# ---------------------------------------------------------------- inventario dei media

def media_inventory(db) -> Dict[str, Dict[str, object]]:
    """media_path → {sha256, size} per i media referenziati nel DB (lesson_files)."""
    from sqlalchemy import select
    from rt.db.models import LessonFile
    from rt.db.session import read_scope
    out: Dict[str, Dict[str, object]] = {}
    with read_scope(db) as s:
        for media_path, sha, size in s.execute(
                select(LessonFile.media_path, LessonFile.sha256, LessonFile.size)
                .where(LessonFile.media_path.is_not(None))):
            out[media_path] = {"sha256": sha or "", "size": int(size or 0)}
    return out


def verify_media(db, media_dir: str, deep: bool = False) -> List[str]:
    """Media referenziati nel DB che mancano in media/ (o, con deep, con hash diverso)."""
    problems = []
    for rel, info in sorted(media_inventory(db).items()):
        path = os.path.join(media_dir, rel)
        if not os.path.isfile(path):
            problems.append(f"{rel}: file mancante")
        elif deep and info["sha256"] and sha256_file(path) != info["sha256"]:
            problems.append(f"{rel}: contenuto diverso da quello registrato")
    return problems


def _folder_lessons(db) -> List[str]:
    from sqlalchemy import select
    from rt.db.models import Lesson
    from rt.db.session import read_scope
    with read_scope(db) as s:
        return sorted(p for p, st in s.execute(select(Lesson.path, Lesson.storage)) if st != "db")


# ---------------------------------------------------------------- backup

def create_backup(dest: Optional[str] = None, say: Callable[[str], None] = print,
                  allow_missing: bool = False, link: bool = False,
                  progress: Optional[Callable[[str, int, int], None]] = None) -> BackupResult:
    from rt.db.engine import require_database, sqlite_file
    from rt.storage import fs

    db = require_database()
    dest = os.path.abspath(os.path.expanduser(dest or default_dest()))
    media_dir = fs.media_dir(db)
    inventory = media_inventory(db)
    missing = [rel for rel in sorted(inventory) if not os.path.isfile(os.path.join(media_dir, rel))]
    if missing and not allow_missing:
        raise BackupError(f"{len(missing)} media referenziati nel database mancano in {media_dir} "
                          f"(es. {missing[0]}). Controlla con 'rt doctor'; per salvare comunque il "
                          "resto usa --allow-missing.")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    snap = os.path.join(dest, BACKUP_PREFIX + stamp)
    if os.path.exists(snap):
        raise BackupError(f"Esiste già {snap}: riprova tra un secondo.")
    tmp_snap = snap + ".partial"
    os.makedirs(tmp_snap)
    result = BackupResult(path=snap, missing=missing)
    try:
        # 1. database
        if progress:
            progress("database", 0, 1)
        db_file = sqlite_file(db.url)
        if db_file:
            from rt.services.data_service import sqlite_copy
            sqlite_copy(db_file, os.path.join(tmp_snap, "rt.db"))
            db_entry = "rt.db"
        elif db.engine.dialect.name == "postgresql":
            _pg_dump(db.url, os.path.join(tmp_snap, "rt.pgdump"))
            db_entry = "rt.pgdump"
        else:
            raise BackupError(f"Backup non supportato per il database {db.engine.dialect.name}.")
        say(f"🗄  Database salvato ({db_entry}).")
        if progress:
            progress("database", 1, 1)

        # 2. media, incrementale per hash
        entries = []
        on_disk = _walk_media(media_dir)
        media_candidates = sorted(set(inventory) | set(on_disk))
        total_media = len(media_candidates)
        if total_media == 0 and progress:
            progress("media", 0, 0)
        for i, rel in enumerate(media_candidates, 1):
            src = os.path.join(media_dir, rel)
            if not os.path.isfile(src):
                if progress:
                    progress("media", i, total_media)
                continue
            sha = str(inventory.get(rel, {}).get("sha256") or "") or sha256_file(src)
            size = os.path.getsize(src)
            target = _store_path(dest, sha)
            if not os.path.isfile(target) or os.path.getsize(target) != size:
                _copy_atomic(src, target, link=link)
                result.media_copied += 1
                result.bytes_copied += size
            entries.append({"path": rel, "sha256": sha, "size": size, "referenced": rel in inventory})
            if progress:
                progress("media", i, total_media)
        result.media_total = len(entries)
        say(f"🎧 Media: {result.media_total} file, {result.media_copied} nuovi copiati "
            f"({result.bytes_copied / 1_048_576:.1f} MB).")

        archive_entries = []
        archive = os.path.join(paths.data_dir(), 'archivio')
        for rel in _walk_media(archive):
            src = os.path.join(archive, rel)
            sha = sha256_file(src)
            target = _store_path(dest, sha)
            if not os.path.isfile(target):
                _copy_atomic(src, target, link=link)
            archive_entries.append({'path': rel, 'sha256': sha, 'size': os.path.getsize(src)})

        # 3. configurazione, segreti cifrati, .env, stato del bot
        from rt.core.config import load_config
        home = paths.config_home()
        config_dir = os.path.join(home, "config")
        if os.path.isdir(config_dir):
            shutil.copytree(config_dir, os.path.join(tmp_snap, "config"))
        env = paths.env_file()
        if os.path.isfile(env):
            shutil.copy2(env, os.path.join(tmp_snap, "env"))
        state_dir = load_config().telegram.state_dir
        if os.path.isdir(state_dir):
            shutil.copytree(state_dir, os.path.join(tmp_snap, "telegram-state"))
        say("⚙️  Configurazione e segreti cifrati salvati.")
        if progress:
            progress("config", 1, 1)

        from rt.core.version import get_current_version
        manifest = {
            "format": FORMAT,
            "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "rt_version": get_current_version(paths.project_root()),
            "database": db_entry,
            "data_dir": paths.data_dir(),
            "media": entries,
            "archivio": archive_entries,
            "missing_media": missing,
        }
        with open(os.path.join(tmp_snap, MANIFEST), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=1, ensure_ascii=False)
        os.replace(tmp_snap, snap)
    except Exception:
        shutil.rmtree(tmp_snap, ignore_errors=True)
        raise
    try:
        os.chmod(snap, 0o700)
    except OSError:
        pass
    result.folder_lessons = _folder_lessons(db)
    result.master_key_warning = master_key_warning()
    if not link:
        prune_backup_store(dest, keep=MAX_SNAPSHOT_BACKUPS)
    return result


def prune_backup_store(dest: Optional[str] = None, keep: int = MAX_SNAPSHOT_BACKUPS) -> Dict[str, int]:
    """Mantiene solo gli ultimi `keep` snapshot in `dest` e rimuove da media-store
    gli hash non più citati da nessun manifest rimasto."""
    dest = os.path.abspath(os.path.expanduser(dest or default_dest()))
    if not os.path.isdir(dest):
        return {"snapshots_removed": 0, "media_removed": 0}

    backups = list_backups(dest)
    kept = backups[:max(0, keep)]
    removed = backups[max(0, keep):]
    snapshots_removed = 0
    for old in removed:
        path = str(old["path"])
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
            snapshots_removed += 1

    referenced_shas: set[str] = set()
    for snap in kept:
        manifest_path = os.path.join(str(snap["path"]), MANIFEST)
        try:
            with open(manifest_path, encoding="utf-8") as f:
                manifest = json.load(f)
        except (OSError, ValueError):
            # Se un manifest rimasto non è leggibile non cancelliamo media dallo store.
            return {"snapshots_removed": snapshots_removed, "media_removed": 0}
        for entry in (manifest.get("media") or []) + (manifest.get("archivio") or []):
            sha = entry.get("sha256")
            if sha:
                referenced_shas.add(str(sha))

    media_removed = 0
    store_dir = os.path.join(dest, STORE)
    if os.path.isdir(store_dir) and not os.path.islink(store_dir):
        for root, _dirs, files in os.walk(store_dir, topdown=False):
            for name in files:
                if name.endswith(".part"):
                    continue
                if name not in referenced_shas:
                    try:
                        os.remove(os.path.join(root, name))
                        media_removed += 1
                    except OSError:
                        pass
            if root != store_dir:
                try:
                    os.rmdir(root)
                except OSError:
                    pass
    return {"snapshots_removed": snapshots_removed, "media_removed": media_removed}


def cleanup_local_backups(
    data_dir: Optional[str] = None,
    *,
    max_db_backups: int = MAX_DB_BACKUPS,
    max_age_days: int = BACKUP_RETENTION_DAYS,
    now: Optional[float] = None,
) -> Dict[str, int]:
    """Pulisce i backup locali in <dati>/backups:
    - backups/prima-aggiornamento/*.zip resta intatto (ha già la sua rotazione)
    - backups/migrazione-* e prima-dello-spostamento-*.db oltre 30 giorni vengono rimossi
    - prima-del-ripristino-* oltre 30 giorni vengono rimossi, ma il più recente resta sempre
    - le altre copie del DB (*.db) tengono solo le ultime 3."""
    base = os.path.join(data_dir or paths.data_dir(), "backups")
    stats = {"expired_removed": 0, "db_rotated": 0, "restore_rotated": 0}
    if not os.path.isdir(base) or os.path.islink(base):
        return stats

    cutoff = (now if now is not None else time.time()) - max_age_days * 86400
    for name in list(os.listdir(base)):
        full = os.path.join(base, name)
        if os.path.islink(full):
            continue
        try:
            mtime = os.path.getmtime(full)
        except OSError:
            continue
        if name.startswith("migrazione-") and os.path.isdir(full):
            if mtime < cutoff:
                shutil.rmtree(full, ignore_errors=True)
                stats["expired_removed"] += 1
        elif name.startswith("prima-dello-spostamento-") and name.endswith(".db") and os.path.isfile(full):
            if mtime < cutoff:
                try:
                    os.remove(full)
                    stats["expired_removed"] += 1
                except OSError:
                    pass

    db_files: List[Tuple[float, str, str]] = []
    restore_dirs: List[Tuple[float, str, str]] = []
    for name in os.listdir(base):
        full = os.path.join(base, name)
        if os.path.islink(full):
            continue
        try:
            mtime = os.path.getmtime(full)
        except OSError:
            continue
        if name.startswith("prima-dello-spostamento-"):
            continue  # ha già la sua scadenza a 30 giorni
        if name.endswith(".db") and os.path.isfile(full):
            db_files.append((mtime, name, full))
        elif name.startswith("prima-del-ripristino-") and os.path.isdir(full):
            restore_dirs.append((mtime, name, full))

    db_files.sort(key=lambda item: (item[0], item[1]), reverse=True)
    for _mtime, _name, full in db_files[max(0, max_db_backups):]:
        try:
            os.remove(full)
            stats["db_rotated"] += 1
        except OSError:
            pass

    # Le cartelle prima-del-ripristino-* contengono i dati sostituiti da un ripristino: si tolgono
    # solo dopo 30 giorni, e la più recente resta comunque.
    restore_dirs.sort(key=lambda item: (item[0], item[1]), reverse=True)
    for mtime, _name, full in restore_dirs[1:]:
        if mtime < cutoff:
            shutil.rmtree(full, ignore_errors=True)
            stats["restore_rotated"] += 1

    return stats


def cleanup_backups_on_startup() -> None:
    """Pulizia automatica all'avvio dei backup nella cartella dati: ultimi snapshot e media-store
    sfoltito (anche gli avanzi dei vecchi «Esporta tutto»), poi rotazione delle copie locali.
    Una cartella di backup scelta con RT_BACKUP_DIR (es. disco esterno) non si tocca all'avvio."""
    prune_backup_store(os.path.join(paths.data_dir(), "backups"), keep=MAX_SNAPSHOT_BACKUPS)
    cleanup_local_backups()


def export_backup(snapshot: str, target_zip: str,
                  progress: Optional[Callable[[str, int, int], None]] = None, *, segreti: bool = False) -> str:
    import zipfile
    snap = resolve_snapshot(snapshot)
    if not os.path.isdir(snap):
        raise BackupError(f"Lo snapshot {snap} non è una cartella di backup valida.")
    manifest_path = os.path.join(snap, MANIFEST)
    if not os.path.isfile(manifest_path):
        raise BackupError(f"Manifest mancante in {snap}.")
    with open(manifest_path, encoding="utf-8") as f:
        manifest = json.load(f)

    store_root = os.path.dirname(snap)
    absent = [e["path"] for e in (manifest.get("media") or []) + (manifest.get("archivio") or [])
              if not os.path.isfile(_store_path(store_root, e["sha256"]))]
    if absent:
        store = os.path.join(store_root, STORE)
        where = (f"manca la cartella {store}" if not os.path.isdir(store)
                 else f"in {store} mancano {len(absent)} media su {len(manifest.get('media') or [])}")
        raise BackupError(f"Backup incompleto: {where} (es. {absent[0]}).")

    target_zip = os.path.abspath(os.path.expanduser(target_zip))
    if not (target_zip.lower().endswith(".rtdb") or target_zip.lower().endswith(".zip")):
        target_zip += ".rtdb"
    os.makedirs(os.path.dirname(target_zip), exist_ok=True)
    part_file = target_zip + ".part"

    snap_base = os.path.basename(snap)
    files_to_pack: List[tuple[str, str, int]] = []
    for root, _dirs, files in os.walk(snap):
        for f in sorted(files):
            full = os.path.join(root, f)
            rel = os.path.relpath(full, snap).replace(os.sep, "/")
            if not segreti and rel == 'config/secrets.enc':
                continue
            arcname = f"{snap_base}/{rel}"
            files_to_pack.append((full, arcname, os.path.getsize(full)))

    seen_sha = set()
    for entry in (manifest.get("media") or []) + (manifest.get("archivio") or []):
        sha = entry["sha256"]
        if sha in seen_sha:
            continue
        seen_sha.add(sha)
        media_full = _store_path(store_root, sha)
        media_arcname = f"{STORE}/{sha[:2]}/{sha}"
        files_to_pack.append((media_full, media_arcname, os.path.getsize(media_full)))

    replacements = {}
    if not segreti:
        manifest['segreti'] = False
        replacements[f'{snap_base}/{MANIFEST}'] = json.dumps(manifest, ensure_ascii=False, indent=1).encode('utf-8')
        env_path = os.path.join(snap, 'env')
        if os.path.isfile(env_path):
            with open(env_path, encoding='utf-8') as stream:
                replacements[f'{snap_base}/env'] = _env_parts(stream.read(), secret=False).encode('utf-8')
    total_bytes = sum(len(replacements[arc]) if arc in replacements else sz for _, arc, sz in files_to_pack)
    bytes_written = 0
    if progress:
        progress("copia", 0, total_bytes)

    try:
        with zipfile.ZipFile(part_file, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
            for full, arcname, _size in files_to_pack:
                if arcname in replacements:
                    payload = replacements[arcname]
                    zf.writestr(arcname, payload)
                    bytes_written += len(payload)
                    if progress:
                        progress('copia', bytes_written, total_bytes)
                    continue
                with open(full, "rb") as src_f, zf.open(arcname, "w") as dst_f:
                    while True:
                        chunk = src_f.read(1024 * 1024)
                        if not chunk:
                            break
                        dst_f.write(chunk)
                        bytes_written += len(chunk)
                        if progress:
                            progress("copia", bytes_written, total_bytes)
        os.replace(part_file, target_zip)
    except Exception:
        if os.path.exists(part_file):
            try:
                os.remove(part_file)
            except OSError:
                pass
        raise
    return target_zip


def _walk_media(media_dir: str) -> List[str]:
    out = []
    if not os.path.isdir(media_dir):
        return out
    for base, _dirs, files in os.walk(media_dir):
        for name in files:
            if name.endswith((".part", ".tmp")):
                continue
            out.append(os.path.relpath(os.path.join(base, name), media_dir).replace(os.sep, "/"))
    return out


def master_key_warning() -> Optional[str]:
    """Il promemoria sulla chiave master, se esiste un archivio cifrato."""
    from rt.security.secrets import MASTER_KEY_ENV, default_store_path
    if not default_store_path().is_file():
        return None
    where = "nella variabile RT_MASTER_KEY" if os.environ.get(MASTER_KEY_ENV) else "nel portachiavi del sistema"
    return (f"🔑 La chiave master che decifra i segreti sta {where} e NON è nel backup. "
            "Salvala a parte (per esempio in un password manager): senza, dopo un ripristino "
            "chiavi API e token andranno reinseriti. Per vederla: 'rt secrets show-key'.")


def _pg_dump(url: str, target: str) -> None:
    from sqlalchemy.engine import make_url
    from rt.core.win_console import win_subprocess_kwargs
    plain = make_url(url).set(drivername="postgresql").render_as_string(hide_password=False)
    try:
        subprocess.run(["pg_dump", "-Fc", "-f", target, plain], check=True, capture_output=True, text=True,
                       **win_subprocess_kwargs())
    except FileNotFoundError as exc:
        raise BackupError("pg_dump non trovato: installa il client di PostgreSQL.") from exc
    except subprocess.CalledProcessError as exc:
        raise BackupError(f"pg_dump non riuscito: {exc.stderr.strip()}") from exc


def list_backups(dest: Optional[str] = None) -> List[Dict[str, object]]:
    dest = os.path.abspath(os.path.expanduser(dest or default_dest()))
    out = []
    if not os.path.isdir(dest):
        return out
    for name in sorted(os.listdir(dest), reverse=True):
        manifest = os.path.join(dest, name, MANIFEST)
        if name.startswith(BACKUP_PREFIX) and os.path.isfile(manifest):
            with open(manifest, encoding="utf-8") as f:
                data = json.load(f)
            out.append({"path": os.path.join(dest, name), "created": data.get("created"),
                        "rt_version": data.get("rt_version"), "media": len(data.get("media") or [])})
    return out


# ---------------------------------------------------------------- ripristino

def resolve_snapshot(path: str) -> str:
    """Accetta una cartella rt-backup-*, un file .rtdb, .zip o la cartella dei backup (prende il più recente)."""
    path = os.path.abspath(os.path.expanduser(path))
    if os.path.isfile(path) and (path.lower().endswith((".rtdb", ".zip")) or zipfile.is_zipfile(path)):
        return path
    if os.path.isfile(os.path.join(path, MANIFEST)):
        return path
    found = list_backups(path)
    if found:
        return str(found[0]["path"])
    raise BackupError(f"Nessun backup di RT in {path}.")


def _verify_restore_objects(store_root, entries, progress):
    objects = {}
    for entry in entries:
        sha, size, name = entry["sha256"], entry.get("size"), entry["path"]
        if type(size) is not int or size < 0 or (sha in objects and objects[sha][0] != size):
            raise BackupError(f"Backup danneggiato. Dimensione non valida per {name}. Usa un’altra copia.")
        objects.setdefault(sha, (size, name))

    total = sum(size for size, _ in objects.values())
    done = 0

    def advance(size):
        nonlocal done
        done += size
        progress("verifica", done, total)

    if progress:
        advance(0)
    for sha, (size, name) in objects.items():
        path = _store_path(store_root, sha)
        try:
            valid = os.path.getsize(path) == size and sha256_file(path, on_chunk=advance if progress else None) == sha
        except OSError as exc:
            raise BackupError(f"Backup danneggiato. Impossibile leggere {name}. Usa un’altra copia.") from exc
        if not valid:
            raise BackupError(f"Backup danneggiato. Contenuto non valido per {name}. Usa un’altra copia.")


def _verify_restore_sqlite(path: str) -> None:
    import sqlite3
    from contextlib import closing
    from pathlib import Path

    message = "Backup danneggiato. Il database SQLite è illeggibile. Usa un’altra copia."
    try:
        if not os.path.getsize(path):
            raise BackupError(message)
        # Controlla il solo file che verrà copiato, senza aprire o creare WAL e SHM.
        uri = Path(path).absolute().as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as conn:
            if conn.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise BackupError(message)
            # quick_check accetta anche un database SQLite estraneo a RT.
            # Queste colonne sono presenti dalla prima migrazione.
            conn.execute("SELECT id, path, ledger_sha FROM lessons LIMIT 0")
    except (OSError, sqlite3.Error) as exc:
        raise BackupError(message) from exc


def restore_backup(source: str, say: Callable[[str], None] = print, check_services: bool = True,
                   progress: Optional[Callable[[str, int, int], None]] = None) -> str:
    """Ripristina un backup nella cartella dati attiva. DB, config e .env attuali vengono
    spostati in <dati>/backups/prima-del-ripristino-<data> dopo la verifica della copia.
    Il callback di avanzamento può interrompere la verifica sollevando un'eccezione.
    Restituisce la cartella dei dati sostituiti."""
    import zipfile
    from rt.db.engine import current_database_url, reset_database_cache, sqlite_file

    snap = resolve_snapshot(source)
    tmp_restore: Optional[str] = None
    try:
        if os.path.isfile(snap) and (snap.lower().endswith(".zip") or zipfile.is_zipfile(snap)):
            inspect_backup_zip(snap)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            tmp_restore = os.path.join(paths.data_dir(), "backups", f"tmp-restore-{stamp}-{os.getpid()}")
            os.makedirs(tmp_restore, exist_ok=True)
            with zipfile.ZipFile(snap, "r") as zf:
                for member in zf.infolist():
                    name = member.filename
                    p = name.replace("\\", "/")
                    parts = [part for part in p.split("/") if part]
                    if p.startswith("/") or ":" in p or ".." in parts:
                        raise BackupError(f"Percorso non sicuro nell'archivio di backup: {name}")
                zf.extractall(tmp_restore)

            candidate_dirs = [d for d in os.listdir(tmp_restore)
                              if d.startswith(BACKUP_PREFIX) and os.path.isdir(os.path.join(tmp_restore, d))]
            if not candidate_dirs or not os.path.isfile(os.path.join(tmp_restore, candidate_dirs[0], MANIFEST)):
                raise BackupError(f"Nessun backup valido nello zip {os.path.basename(snap)}.")
            snap = os.path.join(tmp_restore, candidate_dirs[0])

        with open(os.path.join(snap, MANIFEST), encoding="utf-8") as f:
            manifest = json.load(f)
        if int(manifest.get("format", 0)) > FORMAT:
            raise BackupError("Il backup viene da una versione di RT più recente: aggiorna RT prima.")
        _validate_manifest(manifest)
        portable = manifest.get('segreti') is False
        incoming_db = os.path.join(snap, manifest['database'])
        if not os.path.isfile(incoming_db):
            raise BackupError('Database mancante nel backup. Nulla è stato modificato.')
        store_root = os.path.dirname(snap)
        objects = (manifest.get("media") or []) + (manifest.get("archivio") or [])
        absent = [e["path"] for e in objects
                  if not os.path.isfile(_store_path(store_root, e["sha256"]))]
        if absent:
            store = os.path.join(store_root, STORE)
            where = (f"manca la cartella {store}" if not os.path.isdir(store)
                     else f"in {store} mancano {len(absent)} media su {len(manifest.get('media') or [])}")
            raise BackupError(f"Backup incompleto: {where} (es. {absent[0]}). I media stanno in {STORE}/, "
                              f"accanto a {os.path.basename(snap)}: se hai copiato il backup da un altro disco, "
                              f"copia tutta la cartella che li contiene entrambi, oppure usa lo zip salvato con "
                              f"«Salva una copia». Nulla è stato modificato.")
        if check_services:
            from rt.services.data_service import running_services
            busy = running_services()
            if busy:
                raise BackupError("Prima del ripristino ferma " + ", ".join(busy) + " ('rt service stop').")

        data = paths.data_dir()
        url = current_database_url()
        db_file = sqlite_file(url) if url else None
        if manifest["database"] == "rt.db" and not db_file:
            raise BackupError("Il backup contiene un database SQLite ma RT usa un altro database. "
                              "Nulla è stato modificato.")
        _verify_restore_objects(store_root, objects, progress)
        if manifest["database"] == "rt.db":
            _verify_restore_sqlite(incoming_db)

        stamp = time.strftime("%Y%m%d-%H%M%S")
        aside = os.path.join(data, "backups", f"prima-del-ripristino-{stamp}")
        if os.path.exists(aside):
            import tempfile
            aside = tempfile.mkdtemp(prefix=f'prima-del-ripristino-{stamp}-', dir=os.path.join(data, 'backups'))
        else:
            os.makedirs(aside)

        try:
            if progress:
                progress('database', 0, 1)
            # 1. database
            if manifest["database"] == "rt.db":
                if not db_file:
                    raise BackupError("Il backup contiene un database SQLite ma RT usa un altro database.")
                reset_database_cache()  # su Windows un file SQLite aperto non si può spostare
                for suffix in ("", "-wal", "-shm"):
                    if os.path.exists(db_file + suffix):
                        shutil.move(db_file + suffix, os.path.join(aside, os.path.basename(db_file) + suffix))
                if portable:
                    local_db = os.path.join(data, 'rt.db')
                    if os.path.abspath(local_db) != os.path.abspath(db_file):
                        for suffix in ('', '-wal', '-shm'):
                            if os.path.exists(local_db + suffix):
                                shutil.move(local_db + suffix, os.path.join(aside, 'locale-rt.db' + suffix))
                    db_file = local_db
                    if 'RT_DATABASE_URL' in os.environ:
                        os.environ['RT_DATABASE_URL'] = 'sqlite:///' + db_file
                os.makedirs(os.path.dirname(db_file), exist_ok=True)
                shutil.copy2(incoming_db, db_file)
            else:
                _pg_restore(url, incoming_db)
            reset_database_cache()
            say("🗄  Database ripristinato.")
            if progress:
                progress('database', 1, 1)

            # 2. configurazione e .env
            home = paths.config_home()
            incoming_config = os.path.join(snap, 'config')
            if os.path.isdir(incoming_config):
                current = os.path.join(home, 'config')
                if portable:
                    os.makedirs(current, exist_ok=True)
                    saved_config = os.path.join(aside, 'config')
                    os.makedirs(saved_config, exist_ok=True)
                    for name in os.listdir(current):
                        if name != 'secrets.enc':
                            shutil.move(os.path.join(current, name), os.path.join(saved_config, name))
                    shutil.copytree(incoming_config, current, dirs_exist_ok=True, ignore=shutil.ignore_patterns('secrets.enc'))
                else:
                    if os.path.isdir(current):
                        shutil.move(current, os.path.join(aside, 'config'))
                    shutil.copytree(incoming_config, current)
            current_env = os.path.join(home, '.env')
            incoming_env = os.path.join(snap, 'env')
            if os.path.isfile(incoming_env):
                old_env = ''
                if os.path.isfile(current_env):
                    with open(current_env, encoding='utf-8') as stream:
                        old_env = stream.read()
                    shutil.copy2(current_env, os.path.join(aside, 'env'))
                with open(incoming_env, encoding='utf-8') as stream:
                    imported_env = stream.read()
                if portable:
                    imported_env = _env_parts(imported_env, secret=False).rstrip() + '\n' + _env_parts(old_env, secret=True)
                with open(current_env, 'w', encoding='utf-8') as stream:
                    stream.write(imported_env)
            if portable:
                changed = _reset_imported_paths(home, data, manifest['database'] == 'rt.db')
                if changed:
                    say('Percorsi ripristinati ai valori predefiniti: ' + ', '.join(changed) + '.')
            if progress:
                progress('config', 1, 1)
            if os.path.isdir(os.path.join(snap, "telegram-state")):
                from rt.core.config import load_config
                state_dir = load_config().telegram.state_dir
                if os.path.isdir(state_dir):
                    shutil.move(state_dir, os.path.join(aside, "telegram-state"))
                shutil.copytree(os.path.join(snap, "telegram-state"), state_dir)
            say("⚙️  Configurazione ripristinata.")

            # 3. media: si copiano solo quelli mancanti o diversi
            from rt.db.engine import require_database
            from rt.storage import fs
            db = require_database()  # applica anche le migrazioni se il backup è di una versione precedente
            if portable:
                _relocate_imported_lessons(db)
            media_dir = fs.media_dir(db)
            copied = 0
            media_entries = manifest.get('media') or []
            for index, entry in enumerate(media_entries):
                if progress:
                    progress('media', index, len(media_entries))
                target = os.path.join(media_dir, entry["path"])
                if os.path.isfile(target) and os.path.getsize(target) == entry["size"] and sha256_file(target) == entry["sha256"]:
                    continue
                _copy_atomic(_store_path(store_root, entry["sha256"]), target)
                copied += 1
            if progress:
                progress('media', len(media_entries), len(media_entries))
            for entry in manifest.get('archivio') or []:
                target = os.path.abspath(os.path.join(data, 'archivio', entry['path']))
                root = os.path.abspath(os.path.join(data, 'archivio'))
                if not target.startswith(root + os.sep):
                    raise BackupError('Percorso archivio non valido nel backup.')
                _copy_atomic(_store_path(store_root, entry['sha256']), target)
            say(f"🎧 Media ripristinati: {copied} copiati, {len(manifest.get('media') or []) - copied} già presenti.")
            problems = verify_media(db, media_dir)
            if problems:
                say(f"⚠️  {len(problems)} media referenziati mancano ancora (es. {problems[0]}).")
        except Exception as exc:
            # Da qui in poi i dati di prima sono già stati spostati: va detto dove sono.
            raise BackupError(f"Ripristino interrotto a metà: {exc}. I dati che c'erano prima "
                              f"(database, configurazione, .env) sono in {aside}: "
                              "rimettili nella cartella dati per tornare com'eri.") from exc
        say(f"📦 I dati sostituiti sono in {aside}.")
        cleanup_local_backups(data)
        return aside
    finally:
        if tmp_restore and os.path.exists(tmp_restore):
            shutil.rmtree(tmp_restore, ignore_errors=True)


def _pg_restore(url: str, dump: str) -> None:
    from sqlalchemy.engine import make_url
    from rt.core.win_console import win_subprocess_kwargs
    plain = make_url(url).set(drivername="postgresql").render_as_string(hide_password=False)
    try:
        subprocess.run(["pg_restore", "--clean", "--if-exists", "--no-owner", "-d", plain, dump],
                       check=True, capture_output=True, text=True, **win_subprocess_kwargs())
    except FileNotFoundError as exc:
        raise BackupError("pg_restore non trovato: installa il client di PostgreSQL.") from exc
    except subprocess.CalledProcessError as exc:
        raise BackupError(f"pg_restore non riuscito: {exc.stderr.strip()}") from exc


# ---------------------------------------------------------------- collezioni portabili (senza segreti)

def _secret_name(name):
    import re
    return bool(re.search(r'(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD)(?:_\d+)?$', name.upper()))


def _env_parts(text, *, secret):
    from io import StringIO
    from dotenv.parser import parse_stream
    # Il parser conserva anche i valori multilinea: togliere solo la prima riga non basta.
    return ''.join(binding.original.string for binding in parse_stream(StringIO(text))
                   if bool(binding.key and _secret_name(binding.key)) == secret)


def _validate_manifest(manifest):
    import re
    if not isinstance(manifest, dict) or not isinstance(manifest.get('format'), int) or manifest['format'] < 1:
        raise BackupError('Manifest del backup non valido.')
    if manifest['format'] > FORMAT:
        raise BackupError('Il backup viene da una versione di RT più recente: aggiorna RT prima.')
    if manifest.get('database') not in {'rt.db', 'rt.pgdump'}:
        raise BackupError('Database del backup non valido.')
    for key in ('media', 'archivio'):
        entries = manifest.get(key)
        if entries is None:
            continue
        if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
            raise BackupError('Elenco dei file non valido nel manifest del backup.')
        for entry in entries:
            rel = entry.get('path')
            if not isinstance(rel, str) or not rel:
                raise BackupError('Percorso non valido nel manifest del backup.')
            rel = rel.replace('\\', '/')
            if rel.startswith('/') or ':' in rel or '..' in rel.split('/'):
                raise BackupError('Percorso non sicuro nel manifest del backup.')
            sha = entry.get('sha256')
            if not isinstance(sha, str) or not re.fullmatch('[a-f0-9]{64}', sha):
                raise BackupError('Hash non valido nel manifest del backup.')


def inspect_backup_zip(source):
    """Controllo rapido prima della conferma: non estrae e non modifica la collezione."""
    import zipfile
    try:
        with zipfile.ZipFile(source) as archive:
            manifest, _ = _read_backup_zip(archive)
            return manifest
    except BackupError:
        raise
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as exc:
        raise BackupError('Il file non contiene un backup valido di RT.') from exc


def _read_backup_zip(archive):
    names = archive.namelist()
    for name in names:
        rel = name.replace('\\', '/')
        if rel.startswith('/') or ':' in rel or '..' in rel.split('/'):
            raise BackupError(f'Percorso non sicuro nell’archivio di backup: {name}')
    manifests = [name for name in names if name.count('/') == 1 and name.startswith(BACKUP_PREFIX)
                 and name.endswith('/' + MANIFEST)]
    if len(manifests) != 1:
        raise BackupError('Nessun backup valido nello zip.')
    if archive.getinfo(manifests[0]).file_size > 16 * 1024 * 1024:
        raise BackupError('Manifest del backup troppo grande.')
    manifest = json.loads(archive.read(manifests[0]))
    _validate_manifest(manifest)
    prefix = manifests[0].rsplit('/', 1)[0]
    if prefix + '/' + manifest['database'] not in names:
        raise BackupError('Database mancante nel backup.')
    if manifest['database'] == 'rt.db':
        with archive.open(prefix + '/rt.db') as stream:
            if stream.read(16) != b'SQLite format 3\x00':
                raise BackupError('Database SQLite del backup non valido.')
    return manifest, prefix


@contextmanager
def _collection_copy(source):
    import tempfile
    import zipfile
    from pathlib import Path

    from sqlalchemy import create_engine
    from sqlalchemy.exc import SQLAlchemyError
    from sqlalchemy.orm import sessionmaker
    from rt.db.engine import Database

    with tempfile.TemporaryDirectory(prefix="rt-raccolta-") as directory:
        try:
            zipped = zipfile.ZipFile(os.path.expanduser(source))
        except (OSError, zipfile.BadZipFile) as exc:
            raise BackupError("Il file non contiene una raccolta di RT.") from exc
        with zipped as archive:
            try:
                manifest, prefix = _read_backup_zip(archive)
                if manifest.get("segreti") is not False or manifest["database"] != "rt.db":
                    raise BackupError("Per ripristinare una lezione usa una raccolta SQLite creata con «Esporta tutto».")
                names = archive.namelist()
                if len(names) != len(set(names)):
                    raise BackupError("La raccolta contiene file duplicati.")
                path = os.path.join(directory, "rt.db")
                with archive.open(f"{prefix}/rt.db") as stream, open(path, "wb") as output:
                    shutil.copyfileobj(stream, output, length=1 << 20)
                _verify_restore_sqlite(path)
            except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as exc:
                raise BackupError("Impossibile leggere il database della raccolta.") from exc
            # Le migrazioni storiche possono consultare file o aggiornare la configurazione locale.
            url = f"sqlite:///{Path(path).as_uri()}?mode=ro&immutable=1&uri=true"
            engine = create_engine(url)
            db = Database(url=url, engine=engine, sessions=sessionmaker(bind=engine))
            try:
                yield db, archive, manifest, directory
            except SQLAlchemyError as exc:
                raise BackupError("Impossibile leggere i dati della lezione nella raccolta.") from exc
            finally:
                engine.dispose()


def _collection_lesson(row):
    return {"id": row.id, "cartella": row.folder_name, "data": row.data, "materia": row.materia,
            "docente": row.docente, "titolo": row.titolo, "ripristinabile": row.storage == "db"}


def _collection_lessons(session):
    from sqlalchemy import inspect, literal, select
    from rt.db.models import Lesson

    columns = {column["name"] for column in inspect(session.connection()).get_columns("lessons")}
    teacher = Lesson.docente if "docente" in columns else literal("").label("docente")
    return select(Lesson.id, Lesson.folder_name, Lesson.data, Lesson.materia, teacher, Lesson.titolo, Lesson.storage)


def list_collection_lessons(source: str) -> List[dict]:
    """Elenca gli ID della raccolta, validi solo per il file aperto."""
    from rt.db.models import Lesson
    from rt.db.session import read_scope

    with _collection_copy(source) as (db, _, _, _), read_scope(db) as session:
        return [_collection_lesson(row) for row in session.execute(_collection_lessons(session).order_by(Lesson.id))]


def _selected_lesson(session, lesson_id):
    from rt.db.models import Lesson

    lesson = session.execute(_collection_lessons(session).where(Lesson.id == lesson_id)).one_or_none()
    if lesson is None:
        raise BackupError("La lezione indicata non è nella raccolta.")
    if lesson.storage != "db":
        raise BackupError("Nella raccolta mancano i file della lezione salvata in cartella.")
    return lesson


def preview_collection_lesson(source: str, lesson_id: int) -> dict:
    from sqlalchemy import func, inspect, select
    from rt.core.config import without_config_migrations
    from rt.db.models import CalendarEntryState, Lesson, LessonFile
    from rt.db.session import read_scope
    from rt.services.lesson_import_service import preview_selective_import

    with _collection_copy(source) as (db, _, manifest, _), read_scope(db) as session:
        lesson = _selected_lesson(session, lesson_id)
        info = session.scalar(select(LessonFile.content).where(
            LessonFile.lesson_id == lesson_id, LessonFile.name == "info.yaml"))
        calendar_links = 0
        if inspect(session.connection()).has_table(CalendarEntryState.__tablename__):
            calendar_links = session.scalar(select(func.count()).select_from(CalendarEntryState)
                                            .where(CalendarEntryState.lesson_id == lesson_id))
        preview = {
            "lezione": _collection_lesson(lesson),
            "esclusi": {
                "altre_lezioni": session.scalar(select(func.count()).select_from(Lesson)) - 1,
                "collegamenti_calendario": calendar_links,
                "elementi_archivio": len(manifest.get("archivio") or []),
                "categorie": ["Configurazione e chiavi", "Calendario della raccolta", "Archivio dei materiali",
                              "Media delle altre lezioni", "Coda dei job e stato globale di Telegram",
                              "Note, evidenziazioni e chat dello Studio della raccolta"],
            },
        }
    with without_config_migrations():
        preview["conflitti"] = preview_selective_import(lesson.folder_name, info)
    return preview


def restore_collection_lesson(source: str, lesson_id: int, *, replace_id: Optional[int] = None) -> int:
    """Trasferisce una lezione della raccolta attraverso un archivio .rt di passaggio."""
    import tempfile
    from rt.core.config import without_config_migrations
    from rt.services.lesson_import_service import import_archive

    with tempfile.TemporaryFile() as output:
        _export_collection_lesson(source, lesson_id, output)
        output.seek(0)
        with without_config_migrations():
            return import_archive(output, replace_id=replace_id, selective=True)


def _export_collection_lesson(source, lesson_id, output):
    from sqlalchemy import func, inspect, select
    from rt.db.models import LessonFile, StudyUnit
    from rt.db.session import read_scope
    from rt.services.lesson_import_service import MAX_BYTES, MAX_FILES, validate_snapshot_paths
    from rt.services.study_progress_service import list_units
    from rt.storage.export import write_lesson_snapshot

    with _collection_copy(source) as (db, archive, manifest, directory), read_scope(db) as session:
        lesson = _selected_lesson(session, lesson_id)
        size = func.coalesce(func.length(LessonFile.content), LessonFile.size).label("size")
        files = session.execute(select(LessonFile.id, LessonFile.name, size, LessonFile.media_path, LessonFile.sha256)
                                .where(LessonFile.lesson_id == lesson_id)
                                .order_by(LessonFile.name).limit(MAX_FILES)).all()
        if len(files) >= MAX_FILES or sum(file.size for file in files) > MAX_BYTES:
            raise BackupError("I file della lezione superano il limite di importazione.")
        validate_snapshot_paths(lesson.folder_name, [file.name for file in files])
        entries = manifest.get("media") or []
        media = {entry["path"]: entry for entry in entries}
        if len(media) != len(entries):
            raise BackupError("Il manifest della raccolta contiene percorsi media duplicati.")
        items = _collection_lesson_files(session, archive, directory, files, media)
        study = list_units(lesson_id, db=db) if inspect(session.connection()).has_table(StudyUnit.__tablename__) else None
        write_lesson_snapshot(lesson.folder_name, items, study, output)


def _collection_lesson_files(session, archive, directory, files, media):
    import zipfile
    from sqlalchemy import select
    from rt.db.models import LessonFile

    verified = {}
    for file in files:
        if file.media_path is None:
            content = session.scalar(select(LessonFile.content).where(LessonFile.id == file.id))
            if content is None or (file.sha256 and hashlib.sha256(content).hexdigest() != file.sha256):
                raise BackupError(f"Contenuto del file non valido nella raccolta ({file.name}).")
            yield file.name, content
            continue
        entry = media.get(file.media_path)
        if not entry or entry.get("size") != file.size or (file.sha256 and entry["sha256"] != file.sha256):
            raise BackupError(f"Media mancante o incoerente nella raccolta ({file.name}).")
        sha = entry["sha256"]
        object_path = _store_path(directory, sha)
        if sha in verified and verified[sha] != file.size:
            raise BackupError(f"Dimensione del media non valida ({file.name}).")
        if sha not in verified:
            try:
                member = archive.getinfo(f"{STORE}/{sha[:2]}/{sha}")
                if member.file_size != file.size:
                    raise BackupError(f"Dimensione del media non valida ({file.name}).")
                os.makedirs(os.path.dirname(object_path), exist_ok=True)
                with archive.open(member) as stream, open(object_path, "wb") as output:
                    shutil.copyfileobj(stream, output, length=1 << 20)
            except (KeyError, OSError, zipfile.BadZipFile) as exc:
                raise BackupError(f"Impossibile leggere il media dalla raccolta ({file.name}).") from exc
            _verify_restore_objects(directory, [entry], None)
            verified[sha] = file.size
        yield file.name, object_path


def export_collection(target, *, confirm=None, say=print, progress=None):
    import tempfile
    from rt.db.engine import require_database
    from rt.services.lesson_service import configured_lessons_root
    from rt.storage.migrate import folder_lessons, migrate_storage
    db = require_database()
    folders = folder_lessons(db, configured_lessons_root())
    if folders:
        if confirm is None or not confirm(len(folders)):
            return None
        report = migrate_storage(configured_lessons_root(), backup_root=default_dest(), on_progress=say)
        if report.errors:
            raise BackupError('Migrazione delle lezioni non completata: ' + '; '.join(report.errors))
    # Snapshot di passaggio nella cartella dati (stesso disco dei media, così gli hardlink
    # funzionano e non serve spazio per una seconda copia), cancellato dopo lo .rtdb.
    os.makedirs(paths.data_dir(), exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".rt-export-", dir=paths.data_dir()) as tmp_dir:
        backup = create_backup(dest=tmp_dir, say=say, progress=progress, link=True)
        return export_backup(backup.path, target, progress=progress, segreti=False)


def _reset_imported_paths(home, data, sqlite):
    import yaml
    from dotenv.parser import parse_stream
    from io import StringIO
    from rt.core.config import RTConfig
    defaults = RTConfig().model_dump()
    changed = []
    general = os.path.join(home, 'config', 'general.yaml')
    if os.path.isfile(general):
        with open(general, encoding='utf-8') as stream:
            config = yaml.safe_load(stream) or {}
        def reset(node, fallback, prefix=''):
            for name, value in list(node.items()):
                key = prefix + name
                default = fallback.get(name) if isinstance(fallback, dict) else None
                if isinstance(value, dict):
                    reset(value, default, key + '.')
                elif name.endswith(('_dir', '_root', '_path')) and isinstance(value, str) and value and not os.path.exists(os.path.expanduser(value)):
                    node[name] = default
                    changed.append(key)
        reset(config, defaults)
        if sqlite:
            if config.get('database_url') != 'sqlite:///' + os.path.join(data, 'rt.db'):
                changed.append('database_url')
            config['database_url'] = 'sqlite:///' + os.path.join(data, 'rt.db')
        with open(general, 'w', encoding='utf-8') as stream:
            yaml.safe_dump(config, stream, allow_unicode=True, sort_keys=False)
    env = os.path.join(home, '.env')
    if os.path.isfile(env):
        with open(env, encoding='utf-8') as stream:
            text = stream.read()
        lines = []
        for binding in parse_stream(StringIO(text)):
            name, value = binding.key, binding.value
            if name == 'RT_DATABASE_URL' and sqlite:
                lines.append('RT_DATABASE_URL=sqlite:///' + os.path.join(data, 'rt.db') + '\n')
                changed.append(name)
            elif name == 'RT_DATA_DIR' or (name and name.endswith(('_DIR', '_ROOT', '_PATH')) and value and not os.path.exists(os.path.expanduser(value))):
                changed.append(name)
            else:
                lines.append(binding.original.string)
        with open(env, 'w', encoding='utf-8') as stream:
            stream.write(''.join(lines))
    return changed



def _relocate_imported_lessons(db):
    """I percorsi virtuali del DB devono avere anche la sintassi del nuovo sistema operativo."""
    from sqlalchemy import select
    from rt.db.models import Lesson
    from rt.db.session import session_scope
    from rt.db.sync import relocate_path_keyed_rows
    from rt.services.lesson_service import lessons_root
    from rt.storage import fs
    root = lessons_root()
    with session_scope(db) as session:
        for lesson in session.scalars(select(Lesson).where(Lesson.storage == 'db')):
            # folder_name è il nome, anche quando path arriva da Windows su un Mac.
            name = lesson.folder_name
            if not name or '/' in name or '\\' in name or name in {'.', '..'}:
                raise BackupError('Nome di lezione non valido nel backup.')
            old = lesson.path
            new = os.path.realpath(os.path.join(root, name))
            if old != new:
                lesson.path = new
                relocate_path_keyed_rows(session, old, new)
    fs.reset_cache()


# ------------------------------------------------------------------
# BACKUP PRE-AGGIORNAMENTO E RIPRISTINO (Voce 5)
# ------------------------------------------------------------------

PRE_UPDATE_SUBDIR = os.path.join("backups", "prima-aggiornamento")
MAX_PRE_UPDATE_BACKUPS = 5


def pre_update_dir() -> str:
    """Cartella contenente i backup leggeri creati prima di un aggiornamento."""
    return os.path.join(paths.data_dir(), PRE_UPDATE_SUBDIR)


def list_pre_update_backups() -> List[Dict[str, Any]]:
    """
    Elenco dei backup pre-aggiornamento ordinati dal più recente al più vecchio.
    Ogni elemento contiene:
    - path: percorso assoluto del file zip
    - filename: nome file (es. rt-4.3.8-20261104-164500.zip)
    - version: versione memorizzata nel manifest o ricavata dal nome file
    - created: data di creazione ISO
    - size: dimensione in byte
    """
    import zipfile
    base = pre_update_dir()
    if not os.path.isdir(base):
        return []
    result = []
    for fname in os.listdir(base):
        if not (fname.startswith("rt-") and fname.endswith(".zip")):
            continue
        full_path = os.path.join(base, fname)
        if not os.path.isfile(full_path):
            continue
        version = "?"
        created = ""
        try:
            with zipfile.ZipFile(full_path, "r") as zf:
                if MANIFEST in zf.namelist():
                    data = json.loads(zf.read(MANIFEST).decode("utf-8"))
                    version = data.get("rt_version") or version
                    created = data.get("created") or created
        except Exception:
            pass
        if version == "?":
            parts = fname[:-4].split("-")
            if len(parts) >= 3:
                version = parts[1]
        if not created:
            mtime = os.path.getmtime(full_path)
            created = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(mtime))
        result.append({
            "path": full_path,
            "filename": fname,
            "version": version,
            "created": created,
            "size": os.path.getsize(full_path),
            "mtime": os.path.getmtime(full_path),
        })
    result.sort(key=lambda x: (x["mtime"], x["filename"]), reverse=True)
    return result


def rotate_pre_update_backups(keep: int = MAX_PRE_UPDATE_BACKUPS) -> None:
    """Mantiene solo gli ultimi `keep` backup pre-aggiornamento, eliminando i più vecchi."""
    backups = list_pre_update_backups()
    if len(backups) > keep:
        for old in backups[keep:]:
            try:
                os.remove(old["path"])
            except OSError:
                pass


def inspect_pre_update_backup(path: str) -> Dict[str, Any]:
    """Ispeziona il manifest di un archivio pre-aggiornamento."""
    import zipfile
    if not os.path.isfile(path):
        raise BackupError(f"File di backup non trovato: {path}")
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if MANIFEST not in zf.namelist():
                raise BackupError(f"Archivio non valido (manca {MANIFEST}): {os.path.basename(path)}")
            return json.loads(zf.read(MANIFEST).decode("utf-8"))
    except Exception as exc:
        if isinstance(exc, BackupError):
            raise
        raise BackupError(f"Impossibile leggere il backup {os.path.basename(path)}: {exc}") from exc


def create_pre_update_backup(version: Optional[str] = None) -> str:
    """
    Crea un backup leggero prima dell'aggiornamento:
    - Copia coerente del database SQLite (rt.db)
    - File di testo delle lezioni (.md, .json, .yaml, .yml, .txt)
    - Esclude audio, immagini, PDF e qualsiasi file in media/
    Salva in <cartella dati>/backups/prima-aggiornamento/rt-<versione>-<data-ora>.zip.
    Mantiene solo gli ultimi 5.
    Se fallisce, solleva BackupError.
    """
    import tempfile
    import zipfile
    from datetime import datetime
    from rt.core.version import get_current_version
    from rt.db.engine import current_database_url, sqlite_file
    from rt.services.data_service import sqlite_copy
    from rt.services.lesson_service import configured_lessons_root

    curr_ver = version or get_current_version(paths.project_root())
    dest_dir = pre_update_dir()
    os.makedirs(dest_dir, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    filename = f"rt-{curr_ver}-{stamp}.zip"
    target_zip = os.path.join(dest_dir, filename)
    temp_zip = target_zip + ".part"

    temp_copy_dir = tempfile.mkdtemp(prefix="rt-pre-up-db-")
    try:
        # 1. Copia coerente SQLite se disponibile
        db_file = None
        url = current_database_url()
        candidate = sqlite_file(url) if url else None
        if candidate and os.path.isfile(candidate):
            db_file = candidate
        else:
            for c in (os.path.join(paths.data_dir(), "rt.db"), os.path.join(paths.data_dir(), "db", "rt.db")):
                if os.path.isfile(c):
                    db_file = c
                    break

        db_copy_path = None
        if db_file:
            db_copy_path = os.path.join(temp_copy_dir, "rt.db")
            sqlite_copy(db_file, db_copy_path)

        # 2. Raccoglie cartelle lezioni
        lesson_dirs = set()
        default_lessons = configured_lessons_root() or os.path.join(paths.data_dir(), "lessons")
        if os.path.isdir(default_lessons):
            for entry in os.listdir(default_lessons):
                sub = os.path.join(default_lessons, entry)
                if os.path.isdir(sub) and not entry.startswith("."):
                    lesson_dirs.add(sub)

        try:
            from sqlalchemy import select
            from rt.db.engine import require_database
            from rt.db.models import Lesson
            from rt.db.session import read_scope
            db = require_database()
            with read_scope(db) as session:
                for lpath in session.scalars(select(Lesson.path)):
                    if lpath and os.path.isdir(lpath):
                        lesson_dirs.add(os.path.abspath(lpath))
        except Exception:
            pass

        # 3. Costruisce l'archivio ZIP leggero
        text_extensions = {".md", ".json", ".yaml", ".yml", ".txt"}
        files_archived = []

        with zipfile.ZipFile(temp_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            if db_copy_path and os.path.isfile(db_copy_path):
                zf.write(db_copy_path, "rt.db")
                files_archived.append("rt.db")

            for ldir in sorted(lesson_dirs):
                folder_name = os.path.basename(ldir.rstrip("/\\"))
                for root, dirs, files in os.walk(ldir):
                    # Esclude esplicitamente media, git, cache
                    dirs[:] = [d for d in dirs if d not in ("media", ".git", "__pycache__", "node_modules")]
                    for f in files:
                        ext = os.path.splitext(f)[1].lower()
                        if ext in text_extensions:
                            src_file = os.path.join(root, f)
                            rel_inside_lesson = os.path.relpath(src_file, ldir).replace(os.sep, "/")
                            arcname = f"lessons/{folder_name}/{rel_inside_lesson}"
                            zf.write(src_file, arcname)
                            files_archived.append(arcname)

            # Manifest
            manifest = {
                "format": FORMAT,
                "type": "pre_update",
                "rt_version": curr_ver,
                "created": datetime.now().isoformat(),
                "database": "rt.db" if db_copy_path else None,
                "files_count": len(files_archived),
            }
            zf.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=2))

        os.replace(temp_zip, target_zip)
        rotate_pre_update_backups(MAX_PRE_UPDATE_BACKUPS)
        return target_zip
    except Exception as exc:
        if os.path.exists(temp_zip):
            try:
                os.remove(temp_zip)
            except OSError:
                pass
        raise BackupError(f"Creazione del backup pre-aggiornamento non riuscita: {exc}") from exc
    finally:
        shutil.rmtree(temp_copy_dir, ignore_errors=True)


def restore_pre_update_backup(
    source: Optional[str] = None,
    say: Callable[[str], None] = print,
) -> str:
    """
    Ripristina un backup pre-aggiornamento:
    1. Risolve il file zip (il più recente se None).
    2. Verifica integrità e manifest.
    3. Mette da parte lo stato attuale (database e testi) in <data_dir>/backups/prima-del-ripristino-<data>.
    4. Ripristina il database e i file di testo delle lezioni.
    5. I file media (audio e immagini) restano intatti.
    Restituisce il percorso della cartella che contiene i dati messi da parte.
    """
    import zipfile
    from rt.db.engine import current_database_url, reset_database_cache, sqlite_file
    from rt.services.lesson_service import configured_lessons_root

    if not source:
        backups = list_pre_update_backups()
        if not backups:
            raise BackupError("Nessun backup pre-aggiornamento disponibile da ripristinare.")
        target_zip = backups[0]["path"]
    elif os.path.isfile(source):
        target_zip = source
    else:
        candidate = os.path.join(pre_update_dir(), source)
        if not candidate.endswith(".zip"):
            candidate += ".zip"
        if os.path.isfile(candidate):
            target_zip = candidate
        else:
            backups = list_pre_update_backups()
            matched = [b for b in backups if source in b["filename"] or source in b.get("version", "")]
            if not matched:
                raise BackupError(f"Backup pre-aggiornamento «{source}» non trovato.")
            target_zip = matched[0]["path"]

    manifest = inspect_pre_update_backup(target_zip)
    if manifest.get("type") != "pre_update":
        raise BackupError("Il file selezionato non è un backup pre-aggiornamento valido.")

    # Mette da parte i dati attuali
    data = paths.data_dir()
    stamp = time.strftime("%Y%m%d-%H%M%S")
    aside = os.path.join(data, "backups", f"prima-del-ripristino-{stamp}")
    if os.path.exists(aside):
        import tempfile
        aside = tempfile.mkdtemp(prefix=f"prima-del-ripristino-{stamp}-", dir=os.path.join(data, "backups"))
    else:
        os.makedirs(aside, exist_ok=True)

    url = current_database_url()
    db_file = sqlite_file(url) if url else None
    if not db_file:
        for c in (os.path.join(data, "rt.db"), os.path.join(data, "db", "rt.db")):
            if os.path.isfile(c):
                db_file = c
                break
        if not db_file:
            db_file = os.path.join(data, "rt.db")

    reset_database_cache()
    if os.path.isfile(db_file):
        for suffix in ("", "-wal", "-shm"):
            src_db = db_file + suffix
            if os.path.exists(src_db):
                dest_aside = os.path.join(aside, os.path.basename(db_file) + suffix)
                os.makedirs(os.path.dirname(dest_aside), exist_ok=True)
                shutil.move(src_db, dest_aside)

    lessons_root = configured_lessons_root() or os.path.join(data, "lessons")
    os.makedirs(lessons_root, exist_ok=True)

    with zipfile.ZipFile(target_zip, "r") as zf:
        # Ripristina database
        if "rt.db" in zf.namelist():
            os.makedirs(os.path.dirname(db_file), exist_ok=True)
            with zf.open("rt.db") as src, open(db_file, "wb") as dst:
                shutil.copyfileobj(src, dst)
            say("🗄  Database ripristinato.")

        # Ripristina file di testo delle lezioni
        for name in zf.namelist():
            if name.startswith("lessons/") and not name.endswith("/"):
                rel = name[len("lessons/"):]
                if ".." in rel.split("/") or os.path.isabs(rel):
                    continue  # mai fuori dalla cartella delle lezioni
                target_file = os.path.join(lessons_root, *rel.split("/"))
                if os.path.isfile(target_file):
                    aside_file = os.path.join(aside, "lessons", *rel.split("/"))
                    os.makedirs(os.path.dirname(aside_file), exist_ok=True)
                    shutil.move(target_file, aside_file)
                os.makedirs(os.path.dirname(target_file), exist_ok=True)
                with zf.open(name) as src, open(target_file, "wb") as dst:
                    shutil.copyfileobj(src, dst)

    reset_database_cache()
    say("📝 File di testo delle lezioni ripristinati.")
    cleanup_local_backups(data)
    return aside

