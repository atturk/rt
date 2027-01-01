"""
rt.cli_system
Comandi di installazione e manutenzione (fase G): 'rt data', 'rt app', 'rt service', 'rt backup',
'rt restore', 'rt doctor', 'rt uninstall'. La logica sta in rt.services.data_service,
service_manager, backup_service e doctor_service.
"""
import argparse
import json
import os
import shutil
import sys
from typing import List

from rt.core import paths


def _fail(message: str, code: int = 1) -> None:
    print(f"❌ {message}", file=sys.stderr)
    sys.exit(code)


def _ask_yes(question: str) -> bool:
    return input(f"{question} [S/n] ").strip().lower() not in ("n", "no")


# ---------------------------------------------------------------- rt data

def configure_data_parser(p: argparse.ArgumentParser) -> None:
    sub = p.add_subparsers(dest="data_command", required=False, title="Sottocomandi")
    sub.add_parser("status", help="Mostra dove stanno configurazione, segreti, database e media (default)")
    p_init = sub.add_parser("init", help="Crea la cartella dati di RT (o RT_DATA_DIR)")
    p_init.add_argument("--path", default=None, help="Cartella da usare (default: la cartella dati di RT o RT_DATA_DIR)")
    p_mig = sub.add_parser("migrate", help="Sposta i dati di un'installazione 3.x nella cartella dati")
    p_mig.add_argument("--dry-run", action="store_true", help="Mostra cosa verrebbe spostato, senza toccare nulla")
    sub.add_parser("post-update", help=argparse.SUPPRESS)  # chiamato da 'rt -u' con il codice nuovo


def cmd_data(args: argparse.Namespace) -> None:
    from rt.services import data_service
    command = getattr(args, "data_command", None) or "status"
    if command == "init":
        target = data_service.init_data_dir(args.path)
        print(f"✅ Cartella dati pronta: {target}")
        return
    if command == "post-update":
        interactive = sys.stdin.isatty() and os.environ.get("RT_NONINTERACTIVE") != "1"
        ok = data_service.post_update(confirm=_ask_yes if interactive else None)
        if ok and interactive and sys.stdout.isatty():  # 'rt -u' da terminale, non install.sh
            from rt.core import app_switch
            app_switch.offer(paths.project_root(), _ask_yes)
        sys.exit(0 if ok else 1)
    if command == "migrate":
        try:
            plan = data_service.migrate(dry_run=args.dry_run)
        except data_service.DataDirError as exc:
            _fail(str(exc))
        if plan.already_active:
            print(f"✅ La cartella dati {plan.data_dir} è già in uso: niente da migrare.")
            return
        for note in plan.notes:
            print(f"ℹ️  {note}")
        if args.dry_run:
            if not plan.steps:
                print(f"Niente da spostare: 'rt data migrate' creerà solo la cartella dati {plan.data_dir}.")
            for step in plan.steps:
                verb = {"copy": "copia", "move": "sposta", "sqlite-backup": "copia coerente"}[step.action]
                print(f"• {step.what}: {verb} {step.source} → {step.target}")
            return
        if not plan.steps:
            data_service.init_data_dir(plan.data_dir)
        print(f"✅ Cartella dati in uso: {plan.data_dir}")
        return
    from rt.db.engine import current_database_url, sqlite_file
    from rt.security.secrets import default_store_path
    active = paths.active_data_dir()
    url = current_database_url()
    print(f"Cartella dati:   {active or 'nessuna (disposizione 3.x: esegui rt data migrate)'}")
    print(f"Configurazione:  {paths.config_dir()}")
    print(f"File .env:       {paths.env_file()}")
    print(f"Segreti cifrati: {default_store_path()}")
    print(f"Database:        {(sqlite_file(url) or url.split('@')[-1]) if url else 'disattivato'}")
    if url:
        from rt.db.engine import get_database
        from rt.storage import fs
        db = get_database()
        if db is not None:
            print(f"Media:           {fs.media_dir(db)}")
    print(f"Log dei servizi: {os.path.join(paths.data_dir(), 'logs')}")


# ---------------------------------------------------------------- rt app

def configure_app_parser(p: argparse.ArgumentParser) -> None:
    sub = p.add_subparsers(dest="app_command", required=False, title="Sottocomandi")
    sub.add_parser("install", help="Installa RT.app e passa all'app tenendo i dati (default)")


def cmd_app(args: argparse.Namespace) -> None:
    from rt.core import app_switch, app_update
    try:
        app_switch.switch(paths.project_root())
    except (app_switch.AppSwitchError, app_update.AppUpdateError, OSError) as exc:
        _fail(f"Passaggio all'app non riuscito: {exc}.")


# ---------------------------------------------------------------- rt service

def configure_service_parser(p: argparse.ArgumentParser) -> None:
    sub = p.add_subparsers(dest="service_command", required=False, title="Sottocomandi")
    for name, text in (("status", "Stato dei servizi (default)"), ("install", "Installa e avvia i servizi launchd"),
                       ("uninstall", "Ferma e rimuove i servizi"), ("start", "Avvia i servizi installati"),
                       ("stop", "Ferma i servizi (ripartono al prossimo login)"), ("restart", "Riavvia i servizi")):
        sp = sub.add_parser(name, help=text)
        sp.add_argument("names", nargs="*", metavar="servizio", help="api, worker, menubar (default: tutti)")
        if name == "install":
            sp.add_argument("--no-start", action="store_true", help="Scrive i file ma non avvia i servizi")


def cmd_service(args: argparse.Namespace) -> None:
    from rt.services import service_manager as sm
    command = getattr(args, "service_command", None) or "status"
    names = list(getattr(args, "names", None) or [])
    unknown = [n for n in names if n not in sm.SERVICES]
    if unknown:
        _fail(f"Servizi sconosciuti: {', '.join(unknown)} (disponibili: {', '.join(sm.SERVICES)})", 2)
    try:
        if command == "status":
            if not sm.supported():
                print("I servizi launchd esistono solo su macOS (su Linux: docker compose, docs/SELF_HOSTING.md).")
            for name in (names or sm.default_services()):
                st = sm.status(name)
                state = ("attivo" + (f", pid {st.pid}" if st.pid else "")) if st.running else (
                    "caricato, fermo" if st.loaded else ("installato, fermo" if st.installed else "non installato"))
                print(f"{name:<7} {sm.DESCRIPTIONS[name]:<16} {state}")
            print(f"\nWeb app: http://127.0.0.1:{sm.api_port()} "
                  + ("(risponde)" if sm.api_is_up() else "(non risponde)"))
            return
        if command == "install":
            chosen = names or None
            sm.install(chosen, start=not args.no_start)
            return
        if command == "uninstall":
            if not sm.uninstall(names or None):
                print("Nessun servizio installato.")
            return
        done = {"start": sm.start, "stop": sm.stop, "restart": sm.restart}[command](names or None)
        verb = {"start": "avviati", "stop": "fermati", "restart": "riavviati"}[command]
        print(f"✅ Servizi {verb}: {', '.join(done)}" if done else "Nessun servizio da gestire.")
    except sm.ServiceError as exc:
        _fail(str(exc))


# ---------------------------------------------------------------- rt backup / restore

def configure_backup_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--dest", default=None,
                   help="Cartella dei backup (default: RT_BACKUP_DIR o <cartella dati>/backups; meglio un disco esterno)")
    p.add_argument("--list", action="store_true", help="Elenca i backup nella cartella")
    p.add_argument("--allow-missing", action="store_true",
                   help="Salva anche se alcuni media referenziati nel database mancano")
    p.add_argument("--progress-json", action="store_true", help="Stampa l'avanzamento in JSON riga per riga")
    p.add_argument("--export", default=None, metavar="SNAPSHOT",
                   help="Esporta uno snapshot in un archivio zip completo")
    p.add_argument("--to", default=None, metavar="FILE.ZIP",
                   help="File zip di destinazione per --export")


def cmd_backup(args: argparse.Namespace) -> None:
    from rt.services import backup_service as bs
    if getattr(args, "export", None):
        if not args.to:
            if args.progress_json:
                print(json.dumps({"errore": "Destinazione mancante: specifica --to <file.zip>."}, ensure_ascii=False), flush=True)
                sys.exit(1)
            _fail("Destinazione mancante: specifica --to <file.zip>.")
        if args.progress_json:
            def on_progress(fase: str, fatto: int, totale: int):
                print(json.dumps({"fase": fase, "fatto": fatto, "totale": totale}, ensure_ascii=False), flush=True)
            try:
                target = bs.export_backup(args.export, args.to, progress=on_progress)
                print(json.dumps({"fine": True, "percorso": target}, ensure_ascii=False), flush=True)
            except (bs.BackupError, Exception) as exc:
                print(json.dumps({"errore": str(exc)}, ensure_ascii=False), flush=True)
                sys.exit(1)
        else:
            try:
                target = bs.export_backup(args.export, args.to)
                print(f"✅ Copia salvata: {target}")
            except bs.BackupError as exc:
                _fail(str(exc))
        return

    if args.list:
        found = bs.list_backups(args.dest)
        if not found:
            print(f"Nessun backup in {args.dest or bs.default_dest()}.")
        for b in found:
            print(f"{b['path']}  ({b['created']}, RT {b['rt_version']}, {b['media']} media)")
        return

    if args.progress_json:
        riepilogo: List[str] = []
        def say(line: str):
            riepilogo.append(line)
        def on_progress(fase: str, fatto: int, totale: int):
            print(json.dumps({"fase": fase, "fatto": fatto, "totale": totale}, ensure_ascii=False), flush=True)
        try:
            res = bs.create_backup(args.dest, say=say, allow_missing=args.allow_missing, progress=on_progress)
        except (bs.BackupError, Exception) as exc:
            print(json.dumps({"errore": str(exc)}, ensure_ascii=False), flush=True)
            sys.exit(1)
        riepilogo.append(f"✅ Backup completo: {res.path}")
        if res.missing:
            riepilogo.append(f"⚠️  {len(res.missing)} media referenziati mancavano e non sono nel backup.")
        if res.folder_lessons:
            riepilogo.append(f"⚠️  {len(res.folder_lessons)} lezioni sono ancora in cartella e non sono nel backup: "
                             "spostale nel database con 'rt db migrate-storage'.")
        payload: dict = {
            "fine": True,
            "percorso": res.path,
            "riepilogo": riepilogo,
        }
        if res.master_key_warning:
            # Nell'app la chiave si mostra e si copia dal popup: niente comandi da Terminale.
            payload["avviso_chiave"] = ("Salva questa chiave fuori dal computer: serve a ritrovare "
                                        "le chiavi API se ripristini il backup altrove.")
        print(json.dumps(payload, ensure_ascii=False), flush=True)
        return

    try:
        res = bs.create_backup(args.dest, allow_missing=args.allow_missing)
    except bs.BackupError as exc:
        _fail(str(exc))
    print(f"✅ Backup completo: {res.path}")
    if res.missing:
        print(f"⚠️  {len(res.missing)} media referenziati mancavano e non sono nel backup.")
    if res.folder_lessons:
        print(f"⚠️  {len(res.folder_lessons)} lezioni sono ancora in cartella e non sono nel backup: "
              "spostale nel database con 'rt db migrate-storage'.")
    if res.master_key_warning:
        print(res.master_key_warning)


def configure_restore_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("source", nargs="?", default=None, help="Cartella rt-backup-<data>, file .zip (da «Salva una copia»), o nome del backup pre-aggiornamento")
    p.add_argument("--pre-update", action="store_true", help="Ripristina da un backup creato prima di un aggiornamento")
    p.add_argument("--yes", action="store_true", help="Non chiedere conferma")
    p.add_argument("--json", action="store_true", help="Avanzamento JSON riga per riga")


def cmd_restore(args: argparse.Namespace) -> None:
    from rt.services import backup_service as bs
    if getattr(args, "pre_update", False):
        backups = bs.list_pre_update_backups()
        if not backups:
            _fail("Nessun backup trovato prima di un aggiornamento.")
        chosen_zip = None
        if args.source:
            for b in backups:
                if args.source == b["filename"] or args.source == b["path"] or args.source in b["filename"]:
                    chosen_zip = b["path"]
                    break
            if not chosen_zip:
                _fail(f"Backup pre-aggiornamento «{args.source}» non trovato.")
        else:
            print("Backup disponibili prima di un aggiornamento:")
            for idx, b in enumerate(backups, 1):
                created_str = b.get("created", "").replace("T", " ")[:19]
                print(f"  {idx}. RT {b.get('version', '?')} - {created_str} ({b['filename']})")
            if not args.yes:
                if not sys.stdin.isatty():
                    _fail("Seleziona un backup indicandone il nome oppure usa --yes.")
                ans = input(f"Scegli un backup [1-{len(backups)}, predefinito 1, Annulla con Invio vuoto]: ").strip()
                if not ans:
                    print("Annullato.")
                    return
                try:
                    choice = int(ans)
                    if choice < 1 or choice > len(backups):
                        _fail("Scelta non valida.")
                    chosen_zip = backups[choice - 1]["path"]
                except ValueError:
                    _fail("Numero non valido.")
            else:
                chosen_zip = backups[0]["path"]

        if not args.yes:
            manifest_info = bs.inspect_pre_update_backup(chosen_zip)
            ver = manifest_info.get("rt_version", "?")
            created_str = manifest_info.get("created", "").replace("T", " ")[:19]
            answer = input(f"Ripristinare il backup di RT {ver} del {created_str}? I dati attuali verranno messi da parte. [s/N] ").strip().lower()
            if answer not in ("s", "si", "sì", "y", "yes"):
                print("Annullato.")
                return

        try:
            aside = bs.restore_pre_update_backup(chosen_zip)
            print(f"✅ Ripristino completato con successo. I dati precedenti sono stati salvati in {aside}.")
            print("I file multimediali (audio/immagini) sono rimasti intatti.")
        except Exception as exc:
            _fail(f"Errore durante il ripristino: {exc}")
        return

    if not args.source:
        _fail("Specificare il percorso del backup da ripristinare oppure --pre-update.")
    try:
        snap = bs.resolve_snapshot(args.source)
    except bs.BackupError as exc:
        _fail(str(exc))
    if not args.yes:
        if not sys.stdin.isatty():
            _fail("Conferma richiesta: rilancia con --yes.")
        answer = input(f"Ripristino {snap}: database, configurazione e .env attuali vengono messi da parte. "
                       "Continuare? [s/N] ").strip().lower()
        if answer not in ("s", "si", "sì", "y", "yes"):
            print("Annullato.")
            return
    if getattr(args, 'json', False):
        lines = []
        def progress(fase, fatto, totale):
            print(json.dumps({'fase': fase, 'fatto': fatto, 'totale': totale}, ensure_ascii=False), flush=True)
        try:
            aside = bs.restore_backup(snap, say=lines.append, progress=progress)
            payload = {'fine': True, 'percorso': aside, 'riepilogo': lines}
            from rt.security.secrets import MASTER_KEY_ENV, store_unreadable
            if store_unreadable() and not os.environ.get(MASTER_KEY_ENV, '').strip():
                payload['chiave_mancante'] = True
            print(json.dumps(payload, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({'errore': str(exc)}, ensure_ascii=False), flush=True)
            sys.exit(1)
        return
    try:
        bs.restore_backup(snap)
    except bs.BackupError as exc:
        _fail(str(exc))
    print("✅ Ripristino completato. Riavvia i servizi con 'rt service start'.")
    warning = bs.master_key_warning()
    if warning:
        print("🔑 Se questo Mac è nuovo, reimposta la chiave master (RT_MASTER_KEY o portachiavi) "
              "per leggere i segreti ripristinati.")


# ---------------------------------------------------------------- rt doctor

def configure_doctor_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--json", action="store_true", help="Output JSON")


def cmd_doctor(args: argparse.Namespace) -> None:
    from rt.services.doctor_service import FAIL, OK, WARN, run_checks, summary
    checks = run_checks()
    worst = summary(checks)
    if args.json:
        print(json.dumps({"status": worst or OK, "checks": [c.as_dict() for c in checks]}, ensure_ascii=False, indent=2))
    else:
        icons = {OK: "✅", WARN: "⚠️ ", FAIL: "❌"}
        for c in checks:
            print(f"{icons[c.status]} {c.name}: {c.message}")
            if c.fix and c.status != OK:
                print(f"   → {c.fix}")
        print()
        print({None: "Tutto a posto.", WARN: "Funziona, con qualche avviso.",
               FAIL: "Ci sono problemi da sistemare (vedi →)."}[worst])
    if worst == FAIL:
        sys.exit(1)


# ---------------------------------------------------------------- rt uninstall

def configure_uninstall_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--purge-data", action="store_true",
                   help="Elimina anche la cartella dati (database, media, configurazione; restano i backup)")
    p.add_argument("--yes", action="store_true", help="Non chiedere conferma")


def cmd_uninstall(args: argparse.Namespace) -> None:
    """Rimuove servizi, ambiente Python e web app compilata; dati, lezioni e backup restano
    (salvo --purge-data, che conserva comunque <cartella dati>/backups)."""
    from rt.services import service_manager as sm
    root = paths.project_root()
    data = paths.active_data_dir()
    if not args.yes:
        if not sys.stdin.isatty():
            _fail("Conferma richiesta: rilancia con --yes.")
        what = "servizi, ambiente Python (.venv) e web app"
        if args.purge_data:
            what += f", e la cartella dati {data} (database, media, configurazione)"
        answer = input(f"Rimuovo {what}. Continuare? [s/N] ").strip().lower()
        if answer not in ("s", "si", "sì", "y", "yes"):
            print("Annullato.")
            return
        if args.purge_data and input("Scrivi ELIMINA per cancellare database e media: ").strip() != "ELIMINA":
            print("Annullato.")
            return
    sm.uninstall(say=print)
    _remove_path_line()
    for rel in ("rt/spa", ".venv"):
        target = os.path.join(root, rel)
        if os.path.isdir(target):
            shutil.rmtree(target, ignore_errors=True)
            print(f"🗑  Rimosso {target}")
    if args.purge_data and data:
        for name in os.listdir(data):
            if name != "backups":
                target = os.path.join(data, name)
                if os.path.isdir(target) and not os.path.islink(target):
                    shutil.rmtree(target, ignore_errors=True)
                else:
                    os.remove(target)
        print(f"🗑  Cartella dati svuotata (restano i backup in {os.path.join(data, 'backups')}).")
    print("\n✅ RT disinstallato.")
    if data and not args.purge_data:
        print(f"   Restano i tuoi dati: {data} (database, media, configurazione, backup).")
    print(f"   Resta il codice in {root}: puoi cancellare la cartella a mano.")
    print("   Per reinstallare: rilancia il comando di installazione, ritrova i dati com'erano.")


def _remove_path_line() -> None:
    """Toglie da ~/.zshrc e ~/.bash_profile le righe aggiunte da install.sh."""
    bin_dir = os.path.join(paths.project_root(), "bin")
    for profile in (os.path.expanduser("~/.zshrc"), os.path.expanduser("~/.bash_profile")):
        if not os.path.isfile(profile):
            continue
        with open(profile, encoding="utf-8") as f:
            lines = f.readlines()
        kept = [line for line in lines if bin_dir not in line and line.strip() != "# Aggiunto da RT install.sh"]
        if kept != lines:
            with open(profile, "w", encoding="utf-8") as f:
                f.writelines(kept)
            print(f"🗑  Tolto RT dal PATH in {profile}")


# ---------------------------------------------------------------- rt export / import

def configure_export_parser(parser):
    parser.add_argument('target', help='File ZIP della collezione (senza chiavi API)')
    parser.add_argument('--yes', action='store_true', help='Conferma la migrazione delle lezioni in cartella')
    parser.add_argument('--json', action='store_true', help='Avanzamento JSON riga per riga')


def cmd_export(args):
    from rt.services import backup_service as bs
    lines = []
    def progress(fase, fatto, totale):
        if args.json:
            print(json.dumps({'fase': fase, 'fatto': fatto, 'totale': totale}, ensure_ascii=False), flush=True)
    def confirm(count):
        if args.yes:
            return True
        if not sys.stdin.isatty():
            raise bs.BackupError('Conferma richiesta per spostare le lezioni nel database: rilancia con --yes.')
        return input(f'{count} lezioni sono ancora in una cartella: le sposto nel database e continuo? [s/N] ').strip().lower() in {'s', 'si', 'sì', 'y', 'yes'}
    try:
        target = bs.export_collection(args.target, confirm=confirm, say=lines.append if args.json else print, progress=progress)
        if target is None:
            if not args.json:
                print('Annullato.')
            return
        if args.json:
            print(json.dumps({'fine': True, 'percorso': target, 'riepilogo': [f'Collezione esportata: {target}']}, ensure_ascii=False), flush=True)
        else:
            print(f'Collezione esportata: {target}')
    except Exception as exc:
        if args.json:
            print(json.dumps({'errore': str(exc)}, ensure_ascii=False), flush=True)
            sys.exit(1)
        _fail(str(exc))


def cmd_import(args):
    from rt.services import backup_service as bs
    try:
        manifest = bs.inspect_backup_zip(args.source)
        if manifest.get('segreti') is not False:
            raise bs.BackupError('Per importare una collezione usa uno ZIP creato con «Esporta tutto».')
    except bs.BackupError as exc:
        if getattr(args, 'json', False):
            print(json.dumps({'errore': str(exc)}, ensure_ascii=False), flush=True)
            sys.exit(1)
        _fail(str(exc))
    cmd_restore(args)


def cmd_import_collection_lesson(args: argparse.Namespace) -> None:
    from rt.services import backup_service as bs
    from rt.services.errors import ServiceError

    try:
        if len(args.archives) != 1 or (args.replace_local is not None and args.lesson is None):
            raise bs.BackupError("Indica una sola raccolta e usa --replace-local insieme a --lesson.")
        source = args.archives[0]
        if args.list_lessons:
            lessons = bs.list_collection_lessons(source)
            if args.json:
                print(json.dumps({"lezioni": lessons}, ensure_ascii=False))
                return
            for lesson in lessons:
                label = " · ".join(filter(None, (lesson["data"], lesson["materia"], lesson["docente"],
                                                  lesson["titolo"] or lesson["cartella"])))
                availability = "" if lesson["ripristinabile"] else " (mancano i file)"
                print(f'{lesson["id"]}  {label}{availability}')
            return
        if args.yes:
            lesson_id = bs.restore_collection_lesson(source, args.lesson, replace_id=args.replace_local)
            if args.json:
                print(json.dumps({"fine": True, "lesson_id": lesson_id}, ensure_ascii=False))
            else:
                print(f"Lezione ripristinata (ID locale {lesson_id}).")
                if args.replace_local is not None:
                    print("Trovi la copia .rt della lezione precedente nella cartella backups del database.")
            return
        preview = bs.preview_collection_lesson(source, args.lesson)
        if args.json:
            print(json.dumps(preview, ensure_ascii=False))
            return
        lesson, excluded = preview["lezione"], preview["esclusi"]
        print(f'Lezione {lesson["id"]} · {lesson["titolo"] or lesson["cartella"]}')
        print(f'Lezioni escluse {excluded["altre_lezioni"]}. Elementi dell’archivio esclusi '
              f'{excluded["elementi_archivio"]}. Collegamenti al calendario esclusi '
              f'{excluded["collegamenti_calendario"]}.')
        for label in excluded["categorie"]:
            print(f"  · {label}")
        for conflict in preview["conflitti"]:
            local = conflict["id"]
            detail = f" (ID locale {local})" if local is not None else ""
            print(f'{conflict["motivo"]} {conflict["cartella"]}{detail}')
            if conflict["sostituibile"]:
                print(f'  Per sostituirla usa --replace-local {local}. '
                      f'RT salva una copia .rt e conserva {conflict["collegamenti_locali"]} collegamenti locali.')
        if not preview["conflitti"] or any(item["sostituibile"] for item in preview["conflitti"]):
            print("Aggiungi --yes per confermare il ripristino.")
    except (bs.BackupError, ServiceError, OSError, ValueError) as exc:
        if args.json:
            print(json.dumps({"errore": str(exc), "conflitti": getattr(exc, "details", None)}, ensure_ascii=False))
            sys.exit(1)
        _fail(str(exc))
