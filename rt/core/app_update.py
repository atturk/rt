"""
rt.core.app_update
Aggiornamento dell'app installata (RT.app, setup per Windows) dalle release di GitHub
(stabili, oppure anche beta quando l'interruttore Beta è acceso in Info): si scarica il nuovo
installer della release più recente, si verifica con SHA256SUMS e lo si installa sopra l'app.

- Windows: il setup parte in modalità silenziosa, chiude RT, sostituisce i file e lo riavvia.
- macOS: il .dmg si monta, la nuova RT.app si copia accanto a quella in uso e un processo
  separato le scambia e riapre RT, che riavvia i servizi con il codice nuovo.

Lo stato dell'operazione (scaricamento, installazione, errore) vive nel processo che la
esegue: la pagina Info lo legge con GET /api/v1/system/update.
"""
import hashlib
import http.client
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from typing import Callable, Dict, Optional

from rt.core import bundle, paths
from rt.core.version import (BETA, OFFLINE_ENV, RELEASES_API, STABLE, channel_file, format_version,
                             get_current_version, get_update_channel, is_prerelease, parse_version,
                             set_update_channel)

RELEASES_PAGE = "https://github.com/atturk/rt/releases"
ASSET_NAMES = {
    bundle.MACOS: "RT-{version}-macos-arm64.dmg",
    bundle.WINDOWS: "RT-{version}-windows-x64-setup.exe",
}
CHECK_TTL_SECONDS = 6 * 3600
# GitHub concede 60 richieste all'ora senza login: "Controlla ora" ripetuto non va oltre una ogni minuto.
REFRESH_MIN_SECONDS = 60


class AppUpdateError(RuntimeError):
    pass


@dataclass
class UpdateCheck:
    supported: bool
    current: str
    latest: Optional[str] = None
    available: bool = False
    asset_url: Optional[str] = None
    asset_name: Optional[str] = None
    asset_size: Optional[int] = None
    sums_url: Optional[str] = None
    notes_url: Optional[str] = None
    error: Optional[str] = None
    checked_at: float = field(default_factory=time.time)
    channel: str = "stable"
    prerelease: bool = False


def effective_channel(current: str) -> str:
    """Il valore di get_update_channel() se il file del canale esiste; altrimenti beta
    se is_prerelease(current), altrimenti stable."""
    if os.path.exists(channel_file()):
        return get_update_channel()
    return "beta" if is_prerelease(current) else "stable"


def asset_name(kind: str, version: str) -> str:
    return ASSET_NAMES[kind].format(version=version)


def _get_json(url: str, timeout: float):
    return _fetch_json(url, timeout)


def _fetch_json(url: str, timeout: float):
    req = urllib.request.Request(url, headers={"User-Agent": "RT-Updater",
                                               "Accept": "application/vnd.github.v3+json"})
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except http.client.IncompleteRead:
            # Rete instabile: la risposta si è interrotta a metà, un secondo tentativo di solito basta.
            if attempt:
                raise
            time.sleep(1.0)


def evaluate(release: Dict, kind: Optional[str], current: str, allow_prerelease: bool = False) -> UpdateCheck:
    """Confronta la release con la versione installata."""
    check = UpdateCheck(supported=kind is not None, current=current)
    tag = release.get("tag_name") if isinstance(release, dict) else None
    if not tag or release.get("draft"):
        return check
    is_pre = bool(release.get("prerelease")) or is_prerelease(format_version(tag))
    if is_pre and not allow_prerelease:
        return check
    latest = format_version(tag)
    check.latest = latest
    check.prerelease = is_pre
    check.notes_url = release.get("html_url") or f"{RELEASES_PAGE}/tag/{tag}"
    if kind is None:
        return check
    assets = {a.get("name"): a for a in release.get("assets") or [] if isinstance(a, dict)}
    wanted = assets.get(asset_name(kind, latest))
    sums = assets.get("SHA256SUMS")
    newer = (parse_version(latest) or ()) > (parse_version(current) or ())
    if newer and wanted and sums:
        check.available = True
        check.asset_url = wanted.get("browser_download_url")
        check.asset_name = wanted.get("name")
        check.asset_size = wanted.get("size")
        check.sums_url = sums.get("browser_download_url")
    return check


def check(timeout: float = 8.0, project_root: Optional[str] = None) -> UpdateCheck:
    root = project_root or paths.project_root()
    current = get_current_version(root)
    kind = bundle.kind(root)
    channel = effective_channel(current)
    if os.environ.get(OFFLINE_ENV) == "1":
        return UpdateCheck(supported=kind is not None, current=current, channel=channel,
                           error="Controllo degli aggiornamenti disattivato (RT_UPDATE_OFFLINE=1).")
    try:
        if channel == "beta":
            releases = _get_json(f"{RELEASES_API}?per_page=30", timeout)
            best_rel = None
            best_ver = None
            for rel in releases if isinstance(releases, list) else []:
                if not isinstance(rel, dict) or rel.get("draft"):
                    continue
                tag = rel.get("tag_name")
                if not tag:
                    continue
                v = parse_version(format_version(tag))
                if not v:
                    continue
                if kind is not None:
                    assets = {a.get("name"): a for a in rel.get("assets") or [] if isinstance(a, dict)}
                    if not (assets.get(asset_name(kind, format_version(tag))) and assets.get("SHA256SUMS")):
                        continue
                if best_ver is None or v > best_ver:
                    best_ver = v
                    best_rel = rel
            if best_rel is None:
                info = UpdateCheck(supported=kind is not None, current=current, channel=channel)
            else:
                info = evaluate(best_rel, kind, current, allow_prerelease=True)
                info.channel = channel
        else:
            release = _get_json(f"{RELEASES_API}/latest", timeout)
            info = evaluate(release, kind, current, allow_prerelease=False)
            info.channel = channel
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return UpdateCheck(supported=kind is not None, current=current, channel=channel)
        if exc.code in (403, 429):
            # Limite dell'API (60 richieste l'ora per indirizzo, condiviso da tutti i PC della rete):
            # il feed e i download delle release non ne fanno parte.
            try:
                info = check_from_feed(kind, current, channel, timeout)
            except (urllib.error.URLError, OSError, ValueError):
                info = None
            if info is not None:
                cleanup(info.asset_name if info.available else None)
                return info
        return UpdateCheck(supported=kind is not None, current=current, channel=channel,
                           error=f"GitHub non risponde (HTTP {exc.code}).")
    except (urllib.error.URLError, OSError, ValueError, http.client.HTTPException) as exc:
        return UpdateCheck(supported=kind is not None, current=current, channel=channel,
                           error=f"Impossibile controllare gli aggiornamenti: {getattr(exc, 'reason', exc)}.")
    cleanup(info.asset_name if info.available else None)
    return info


def _get_text(url: str, timeout: float) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "RT-Updater"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.read().decode("utf-8", "replace")


def feed_tags(atom: str) -> list:
    """I tag delle release nel feed Atom di GitHub (le più recenti)."""
    import re
    return list(dict.fromkeys(re.findall(r'/releases/tag/([^"<>\s]+)"', atom)))


def check_from_feed(kind: Optional[str], current: str, channel: str, timeout: float) -> UpdateCheck:
    """Il controllo senza API: il feed delle release dà i tag, SHA256SUMS conferma che
    l'installer è allegato. Gli URL di download di GitHub hanno una forma fissa."""
    tags = [t for t in feed_tags(_get_text(f"{RELEASES_PAGE}.atom", timeout)) if parse_version(format_version(t))]
    if channel != "beta":
        tags = [t for t in tags if not is_prerelease(format_version(t))]
    if not tags:
        raise ValueError("Feed delle release vuoto")
    tag = max(tags, key=lambda t: parse_version(format_version(t)))
    release = {"tag_name": tag, "prerelease": is_prerelease(format_version(tag)),
               "html_url": f"{RELEASES_PAGE}/tag/{tag}", "assets": []}
    newer = (parse_version(format_version(tag)) or ()) > (parse_version(current) or ())
    if kind is not None and newer:
        name = asset_name(kind, format_version(tag))
        sums_url = f"{RELEASES_PAGE}/download/{tag}/SHA256SUMS"
        try:
            listed = expected_sha256(_get_text(sums_url, timeout), name)
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise
            listed = None
        if listed:
            release["assets"] = [{"name": name, "browser_download_url": f"{RELEASES_PAGE}/download/{tag}/{name}"},
                                 {"name": "SHA256SUMS", "browser_download_url": sums_url}]
    info = evaluate(release, kind, current, allow_prerelease=channel == "beta")
    info.channel = channel
    return info


# ------------------------------------------------------------------ download e verifica

def _updates_dir() -> str:
    target = os.path.join(paths.data_dir(), "updates")
    os.makedirs(target, exist_ok=True)
    return target


def installing_file() -> str:
    return os.path.join(_updates_dir(), "installing.json")


def last_error_file() -> str:
    return os.path.join(_updates_dir(), "last_error.txt")


def clear_last_error() -> None:
    _remove(os.path.join(paths.data_dir(), "updates", "last_error.txt"))


def expected_sha256(sums_text: str, name: str) -> Optional[str]:
    for line in sums_text.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1].lstrip("*") == name:
            return parts[0].lower()
    return None


# Secondi senza ricevere dati prima di dichiarare caduta la connessione: con un cambio di
# rete il socket resta appeso e senza un limite breve l'app sembra bloccata.
READ_TIMEOUT = 20


def _megabytes(size: int) -> str:
    return f"{size / (1 << 20):.1f} MB".replace(".", ",")


def _interrupted(done: int, total: Optional[int]) -> AppUpdateError:
    """Errore chiaro quando la rete cade o cambia durante il download."""
    progress = f" dopo {_megabytes(done)}" + (f" su {_megabytes(total)}" if total else "") if done else ""
    return AppUpdateError(f"La connessione si è interrotta durante il download dell'aggiornamento{progress}. "
                          "Controlla la rete e riprova: il download riprende da dove si era fermato.")


def _sha256_file(path: str):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    return digest


def _finalize_download(partial: str, target: str, info: UpdateCheck, hex_digest: str, expected: str) -> str:
    if hex_digest != expected:
        _remove(partial)
        raise AppUpdateError("Il file scaricato non corrisponde a SHA256SUMS: aggiornamento annullato.")
    os.replace(partial, target)
    ready_data = {
        "version": info.latest,
        "asset_name": info.asset_name,
        "sha256": hex_digest,
        "size": os.path.getsize(target),
    }
    with open(os.path.join(_updates_dir(), "ready.json"), "w", encoding="utf-8") as f:
        json.dump(ready_data, f)
    with STATE.lock:
        if STATE.phase == "verifying":
            STATE.phase = "ready"
    return target


def download(info: UpdateCheck, on_progress: Callable[[int, Optional[int]], None] = lambda done, total: None,
             opener: Callable = urllib.request.urlopen) -> str:
    """Scarica l'installer (con ripresa via Range su .part) e lo verifica con SHA256SUMS."""
    if not (info.asset_url and info.asset_name and info.sums_url):
        raise AppUpdateError("Nessun aggiornamento da scaricare.")
    cleanup(info.asset_name)
    headers = {"User-Agent": "RT-Updater"}
    try:
        with opener(urllib.request.Request(info.sums_url, headers=headers), timeout=READ_TIMEOUT) as resp:
            sums = resp.read().decode("utf-8", "replace")
    except (urllib.error.URLError, OSError):
        raise AppUpdateError("Non riesco a raggiungere il server degli aggiornamenti: controlla la "
                             "connessione e riprova.") from None
    expected = expected_sha256(sums, info.asset_name)
    if not expected:
        raise AppUpdateError(f"SHA256SUMS non elenca {info.asset_name}.")
    target = os.path.join(_updates_dir(), info.asset_name)
    partial = target + ".part"
    total = info.asset_size or None
    resume_from = os.path.getsize(partial) if os.path.isfile(partial) else 0
    if total is not None and resume_from > total:
        _remove(partial)
        resume_from = 0
    if total is not None and resume_from == total and resume_from > 0:
        with STATE.lock:
            STATE.phase = "verifying"
        digest = _sha256_file(partial)
        return _finalize_download(partial, target, info, digest.hexdigest(), expected)

    done = resume_from

    def _open_asset(offset: int):
        req_headers = dict(headers)
        if offset > 0:
            req_headers["Range"] = f"bytes={offset}-"
        return opener(urllib.request.Request(info.asset_url, headers=req_headers), timeout=READ_TIMEOUT)

    try:
        try:
            resp = _open_asset(resume_from)
        except urllib.error.HTTPError as exc:
            if exc.code == 416 and resume_from > 0:
                _remove(partial)
                resume_from = 0
                done = 0
                resp = _open_asset(0)
            else:
                raise
        with resp:
            status = getattr(resp, "status", None)
            if status is None and hasattr(resp, "getcode"):
                status = resp.getcode()
            if status is None:
                status = 200
            resp_headers = getattr(resp, "headers", None) or {}
            if status == 206 and resume_from > 0:
                content_range = resp_headers.get("Content-Range", "")
                if content_range and not content_range.startswith(f"bytes {resume_from}-"):
                    resume_from = 0
            elif resume_from > 0:
                resume_from = 0

            cl = int(resp_headers.get("Content-Length") or 0)
            if resume_from > 0:
                digest = _sha256_file(partial)
                done = resume_from
                total = info.asset_size or ((resume_from + cl) if cl else None)
                on_progress(done, total)
                mode = "ab"
            else:
                digest = hashlib.sha256()
                done = 0
                total = info.asset_size or (cl or None)
                mode = "wb"

            with open(partial, mode) as out:
                while True:
                    chunk = resp.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
                    digest.update(chunk)
                    done += len(chunk)
                    on_progress(done, total)
        with STATE.lock:
            STATE.phase = "verifying"
    except (urllib.error.URLError, OSError, http.client.HTTPException):
        raise _interrupted(done, total) from None
    if total and done < total:
        # Il server ha chiuso la connessione prima della fine: conserva .part per riprendere.
        raise _interrupted(done, total)
    return _finalize_download(partial, target, info, digest.hexdigest(), expected)


def ready_file(info: Optional[UpdateCheck]) -> Optional[str]:
    """Il percorso dell'installer se ready.json indica la stessa version e lo stesso asset_name di info,
    e il file esiste con la stessa dimensione. Altrimenti None."""
    if not info or not info.latest or not info.asset_name:
        return None
    ready_json_path = os.path.join(_updates_dir(), "ready.json")
    if not os.path.isfile(ready_json_path):
        return None
    try:
        with open(ready_json_path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    if data.get("version") != info.latest or data.get("asset_name") != info.asset_name:
        return None
    installer_path = os.path.join(_updates_dir(), info.asset_name)
    if not os.path.isfile(installer_path):
        return None
    try:
        actual_size = os.path.getsize(installer_path)
    except OSError:
        return None
    expected_size = data.get("size")
    if expected_size is None or actual_size != expected_size:
        return None
    return installer_path


def cleanup(keep: Optional[str] = None) -> None:
    """Toglie da updates/ gli installer, i .part e ready.json che non riguardano keep."""
    updates = _updates_dir()
    ready_json_path = os.path.join(updates, "ready.json")
    if os.path.isfile(ready_json_path):
        if not keep:
            _remove(ready_json_path)
        else:
            try:
                with open(ready_json_path, encoding="utf-8") as f:
                    data = json.load(f)
                if not isinstance(data, dict) or data.get("asset_name") != keep:
                    _remove(ready_json_path)
            except (OSError, ValueError):
                _remove(ready_json_path)
    try:
        entries = os.listdir(updates)
    except OSError:
        return
    for name in entries:
        if name == "ready.json" or name.endswith(".log"):
            continue
        is_installer = name.endswith(".dmg") or name.endswith(".exe") or name.endswith(".part")
        if not is_installer:
            continue
        if keep and (name == keep or name == f"{keep}.part"):
            continue
        _remove(os.path.join(updates, name))


def _remove(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


# ------------------------------------------------------------------ installazione

def _detached() -> Dict:
    if sys.platform == "win32":
        # CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: il setup sopravvive alla chiusura di RT
        return {"creationflags": 0x08000000 | 0x00000008 | 0x00000200, "close_fds": True}
    return {"start_new_session": True, "close_fds": True}


def install_windows(installer: str) -> None:
    """Il setup chiude RT (anche worker e finestre), sostituisce i file e lo riapre."""
    subprocess.Popen([installer, "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS",
                      f"/LOG={os.path.join(_updates_dir(), 'setup.log')}"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     **_detached())


def copy_app_from_dmg(dmg: str, target: str) -> None:
    """Copia RT.app dal .dmg in target, senza quarantena: niente avviso di Gatekeeper per
    un'app non firmata che RT ha scaricato e verificato da sé."""
    if os.path.lexists(target):
        raise AppUpdateError(f"{target} esiste già: non la sostituisco.")
    mount = tempfile.mkdtemp(prefix="rt-update-")
    try:
        # Lo SHA256 del .dmg è già verificato: la verifica di hdiutil rileggerebbe tutto il file.
        install_log("monto il .dmg")
        _run(["hdiutil", "attach", "-nobrowse", "-readonly", "-noautoopen", "-noverify", "-noautofsck",
              "-mountpoint", mount, dmg])
        try:
            source = os.path.join(mount, "RT.app")
            if not os.path.isdir(source):
                raise AppUpdateError("Il .dmg non contiene RT.app.")
            install_log("copio RT.app")
            _run(["ditto", "--noqtn", source, target])
            install_log("RT.app copiata")
        finally:
            subprocess.run(["hdiutil", "detach", mount, "-force"], capture_output=True, check=False)
    finally:
        shutil.rmtree(mount, ignore_errors=True)


def install_macos(dmg: str, project_root: Optional[str] = None) -> None:
    """Lancia un helper staccato che chiude subito la finestra, monta il .dmg, copia RT.app
    senza quarantena (ditto --noqtn), scambia le app e riapre RT."""
    app = bundle.app_path(project_root)
    if not app:
        raise AppUpdateError("Non trovo RT.app: scarica l'aggiornamento dalla pagina delle release.")
    parent = os.path.dirname(app)
    getuid = getattr(os, "getuid", None)
    try:
        owner = os.stat(app).st_uid
    except OSError:
        owner = None
    if getuid is not None and owner is not None and owner != getuid():
        raise AppUpdateError(
            "RT.app è stata installata da un altro utente del Mac: per aggiornarla trascina la nuova "
            "versione in Applicazioni (serve la password di amministratore)."
        )
    if not os.access(parent, os.W_OK):
        raise AppUpdateError(f"Non posso scrivere in {parent}: scarica l'aggiornamento dalla pagina delle release.")
    staging = app + ".update"
    old = app + ".old"
    # La finestra va chiusa subito e prima di riaprire: con la vecchia ancora viva "open"
    # riporterebbe davanti quella invece di avviare la nuova RT.app.
    script = (
        'rm -f "$LAST_ERROR"; '
        'printf \'{"pid": %s}\\n\' "$$" > "$INSTALLING_JSON"; '
        'MOUNT=""; '
        'cleanup_mount() { '
        '  if [ -n "$MOUNT" ]; then '
        '    hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true; '
        '    rmdir "$MOUNT" 2>/dev/null || true; '
        '    MOUNT=""; '
        '  fi; '
        '}; '
        'fail() { '
        '  MSG="$1"; '
        '  echo "$(date "+%Y-%m-%d %H:%M:%S") errore: $MSG"; '
        '  cleanup_mount; '
        '  rm -rf "$NEW"; '
        '  printf \'%s\\n\' "$MSG" > "$LAST_ERROR"; '
        '  rm -f "$INSTALLING_JSON"; '
        '  open "$APP" --args --update-failed; '
        '  exit 1; '
        '}; '
        'trap \'rm -f "$INSTALLING_JSON"; cleanup_mount\' EXIT; '
        'sleep 1; '
        'if [ -f "$WINDOW_PID" ]; then '
        '  PID=$(cat "$WINDOW_PID"); '
        '  case "$PID" in ""|*[!0-9]*) ;; *) kill "$PID" 2>/dev/null || true; '
        '  i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done ;; esac; '
        '  rm -f "$WINDOW_PID"; '
        'fi; '
        'MOUNT=$(mktemp -d "${TMPDIR:-/tmp}/rt-update.XXXXXX") || fail "Impossibile preparare il montaggio del .dmg."; '
        'echo "$(date "+%Y-%m-%d %H:%M:%S") monto il .dmg"; '
        'ERR=$(hdiutil attach -nobrowse -readonly -noautoopen -noverify -noautofsck -mountpoint "$MOUNT" "$DMG" 2>&1) '
        '|| fail "Impossibile montare il .dmg: $ERR"; '
        '[ -d "$MOUNT/RT.app" ] || fail "Il .dmg non contiene RT.app."; '
        'echo "$(date "+%Y-%m-%d %H:%M:%S") copio RT.app"; '
        'rm -rf "$NEW"; '
        'ERR=$(ditto --noqtn "$MOUNT/RT.app" "$NEW" 2>&1) || fail "Impossibile copiare RT.app: $ERR"; '
        'echo "$(date "+%Y-%m-%d %H:%M:%S") RT.app copiata"; '
        'cleanup_mount; '
        'echo "$(date "+%Y-%m-%d %H:%M:%S") scambio le app"; '
        'rm -rf "$OLD"; '
        'if ! mv "$APP" "$OLD" || ! mv "$NEW" "$APP"; then '
        '  [ ! -d "$APP" ] && [ -d "$OLD" ] && mv "$OLD" "$APP" 2>/dev/null || true; '
        '  fail "Impossibile sostituire RT.app."; '
        'fi; '
        'rm -rf "$OLD"; '
        'rm -f "$INSTALLING_JSON"; '
        'echo "$(date "+%Y-%m-%d %H:%M:%S") riapro RT"; '
        'open "$APP" --args --after-update'
    )
    install_log("avvio aggiornamento in background e chiudo RT")
    log = open(os.path.join(_updates_dir(), "install.log"), "a", encoding="utf-8")
    try:
        subprocess.Popen(["/bin/sh", "-c", script],
                         # senza RT_DATA_DIR dei servizi: "open" la passerebbe alla nuova RT.app
                         env={**{k: v for k, v in os.environ.items() if k != paths.DATA_DIR_ENV}, "APP": app, "NEW": staging, "OLD": old,
                              "DMG": dmg,
                              "WINDOW_PID": os.path.join(paths.data_dir(), "run", "window.pid"),
                              "INSTALLING_JSON": installing_file(),
                              "LAST_ERROR": last_error_file()},
                         stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                         **_detached())
    finally:
        log.close()


def _run(command) -> None:
    from rt.core.win_console import win_subprocess_kwargs
    try:
        res = subprocess.run(command, capture_output=True, text=True, timeout=600, **win_subprocess_kwargs())
    except (OSError, subprocess.SubprocessError) as exc:
        raise AppUpdateError(f"{command[0]}: {exc}") from None
    if res.returncode != 0:
        raise AppUpdateError(f"{command[0]}: {(res.stderr or res.stdout).strip()}")


def install(installer: str, project_root: Optional[str] = None) -> None:
    from rt.services.backup_service import create_pre_update_backup
    try:
        create_pre_update_backup(get_current_version(project_root or paths.project_root()))
    except Exception as exc:
        raise AppUpdateError(f"Backup pre-aggiornamento non riuscito: {exc}. Aggiornamento annullato.") from exc
    kind = bundle.kind(project_root)
    if kind == bundle.WINDOWS:
        install_windows(installer)
    elif kind == bundle.MACOS:
        install_macos(installer, project_root)
    else:
        raise AppUpdateError("Questa installazione si aggiorna con 'rt -u'.")


def start_install(info: UpdateCheck) -> None:
    """Verifica di nuovo lo SHA256 del file su disco contro ready.json, poi phase = 'installing' e install(path)."""
    clear_last_error()
    with STATE.lock:
        if STATE.phase == "installing":
            raise AppUpdateError("Un aggiornamento è già in corso.")
        STATE.phase = "verifying"
    path = ready_file(info)
    if not path:
        raise AppUpdateError("File di aggiornamento non pronto per l'installazione.")
    ready_json_path = os.path.join(_updates_dir(), "ready.json")
    try:
        with open(ready_json_path, encoding="utf-8") as f:
            data = json.load(f)
        expected_sha = data.get("sha256")
    except (OSError, ValueError):
        cleanup(None)
        raise AppUpdateError("ready.json non valido.") from None
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            while chunk := f.read(1 << 20):
                digest.update(chunk)
    except OSError as exc:
        cleanup(None)
        raise AppUpdateError(f"Impossibile leggere l'installer: {exc}") from None
    if not expected_sha or digest.hexdigest().lower() != expected_sha.lower():
        cleanup(None)
        with STATE.lock:
            STATE.phase = "error"
            STATE.error = "Hash dell'installer non corrispondente: file eliminato."
        raise AppUpdateError("Hash dell'installer non corrispondente.")

    with STATE.lock:
        if STATE.phase == "installing":
            raise AppUpdateError("Un aggiornamento è già in corso.")
        STATE.phase, STATE.error = "installing", None
        STATE.target = info.latest

    # Montare il .dmg e copiare RT.app richiede minuti: la richiesta torna subito e la pagina
    # segue la fase "installing" (o l'errore) con GET /system/update.
    def work() -> None:
        try:
            install_log(f"installo RT {info.latest} da {os.path.basename(path)}")
            install(path)
        except Exception as exc:  # noqa: BLE001
            install_log(f"errore: {exc}")
            with STATE.lock:
                STATE.phase = "error"
                STATE.error = str(exc) if isinstance(exc, AppUpdateError) else f"Installazione non riuscita: {exc}"

    threading.Thread(target=work, name="rt-app-install", daemon=True).start()


def install_log(message: str) -> None:
    """updates/install.log: i passaggi dell'installazione con l'ora, per capire dove si ferma."""
    try:
        with open(os.path.join(_updates_dir(), "install.log"), "a", encoding="utf-8", newline="\n") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n")
    except OSError:
        pass


# ------------------------------------------------------------------ stato per l'API

class _State:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.phase = "idle"  # idle | downloading | verifying | ready | installing | error
        self.downloaded = 0
        self.total: Optional[int] = None
        self.error: Optional[str] = None
        self.target: Optional[str] = None
        self.last_check: Optional[UpdateCheck] = None
        self.checked_at = 0.0

    def snapshot(self) -> Dict:
        with self.lock:
            return {"phase": self.phase, "downloaded": self.downloaded, "total": self.total,
                    "error": self.error, "target": self.target}


STATE = _State()


def cached_check(refresh: bool = False) -> UpdateCheck:
    last = STATE.last_check
    now = time.time()
    if last is not None and last.channel == effective_channel(last.current):
        if not refresh and last.error is None and now - last.checked_at < CHECK_TTL_SECONDS:
            return last
        if now - STATE.checked_at < REFRESH_MIN_SECONDS:
            return last
    result = check()
    STATE.checked_at = now
    if (result.error and last is not None and last.error is None
            and (last.current, last.channel) == (result.current, result.channel)):
        # GitHub non risponde (limite di richieste, rete): vale ancora l'ultimo controllo riuscito,
        # così un download già trovato si può scaricare e installare.
        return last
    STATE.last_check = result
    return result


def is_installing(pid_alive: Optional[Callable[[int], bool]] = None) -> bool:
    """True se updates/installing.json indica un helper con PID ancora vivo; altrimenti lo cancella."""
    path = os.path.join(paths.data_dir(), "updates", "installing.json")
    if not os.path.isfile(path):
        return False
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        pid = int(data.get("pid", 0)) if isinstance(data, dict) else 0
    except (OSError, ValueError, TypeError):
        pid = 0
    if pid_alive is None:
        from rt.window import _pid_alive as pid_alive
    if pid > 0 and pid_alive(pid):
        return True
    _remove(path)
    return False


def sync_last_error(target: Optional[str] = None) -> None:
    """Se l'helper staccato ha lasciato updates/last_error.txt e non sta più lavorando,
    porta lo stato in fase 'error' e rimuove il file."""
    err_path = os.path.join(paths.data_dir(), "updates", "last_error.txt")
    if not os.path.isfile(err_path) or is_installing():
        return
    try:
        with open(err_path, encoding="utf-8") as f:
            message = f.read().strip() or "Aggiornamento non riuscito."
    except OSError:
        return
    _remove(err_path)
    with STATE.lock:
        if STATE.phase in ("idle", "installing"):
            STATE.phase = "error"
            STATE.error = message
            if not STATE.target and target:
                STATE.target = target


def start_download(info: UpdateCheck) -> bool:
    """Scarica in un thread; False se un download o aggiornamento è già in corso."""
    clear_last_error()
    with STATE.lock:
        if STATE.phase in ("downloading", "installing"):
            return False
        STATE.phase, STATE.downloaded, STATE.total = "downloading", 0, info.asset_size
        STATE.error, STATE.target = None, info.latest

    def progress(done: int, total: Optional[int]) -> None:
        with STATE.lock:
            STATE.downloaded, STATE.total = done, total

    def work() -> None:
        try:
            download(info, progress)
            with STATE.lock:
                STATE.phase = "ready"
        except AppUpdateError as exc:
            with STATE.lock:
                STATE.phase, STATE.error = "error", str(exc)
        except Exception as exc:  # noqa: BLE001
            with STATE.lock:
                STATE.phase, STATE.error = "error", f"Download non riuscito: {exc}"

    threading.Thread(target=work, name="rt-app-download", daemon=True).start()
    return True


start = start_download


def as_dict(info: UpdateCheck) -> Dict:
    data = asdict(info)
    data.pop("sums_url", None)
    data["ready"] = bool(ready_file(info))
    return data


# ------------------------------------------------------------------ 'rt -u' dall'app

def run_cli(project_root: str, wants_beta: bool = False) -> int:
    if wants_beta:
        try:
            set_update_channel(BETA)
        except OSError as exc:
            print(f"❌ Impossibile impostare il canale beta: {exc}", file=sys.stderr)
            return 1
    info = check(project_root=project_root)
    if info.error:
        print(f"❌ {info.error}", file=sys.stderr)
        return 1
    if not info.available:
        if info.latest and is_prerelease(info.current):
            print(f"Hai la beta {info.current}: l'app passerà alla prossima versione stabile appena esce.")
        else:
            print(f"Sei già aggiornato all'ultima versione ({info.current}).")
        return 0
    print(f"Scarico RT {info.latest}...")
    last = [-1]

    def progress(done: int, total: Optional[int]) -> None:
        if total:
            percent = done * 100 // total
            if percent // 10 != last[0]:
                last[0] = percent // 10
                print(f"  {percent}%", flush=True)
    try:
        path = download(info, progress)
        install(path, project_root)
    except AppUpdateError as exc:
        print(f"❌ {exc}", file=sys.stderr)
        return 1
    print(f"✅ Installo RT {info.latest}: RT si chiude e si riapre da solo.")
    return 0
