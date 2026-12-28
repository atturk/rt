"""
tests/test_secret_store.py
RT4-C1: archivio segreti cifrato (rt/security/secrets.py) e priorità delle sorgenti.
"""
import json
import logging
import os
import stat
import subprocess
import sys
import types
from unittest import mock

import pytest

from rt.core.config import load_env_file
from rt.llm.credentials import GLOBAL_CREDENTIALS, CredentialRef
from rt.security import secrets as sec
from rt.security.secrets import (
    EncryptedFileSecretStore,
    EnvSecretStore,
    SecretStoreError,
    generate_master_key,
)

SECRET = "sk-or-v1-supersegreto-0123456789"


@pytest.fixture
def store_env(tmp_path, monkeypatch):
    """Archivio in tmp_path, chiave in RT_MASTER_KEY, nessun accesso al portachiavi."""
    key = generate_master_key()
    path = tmp_path / "config" / "secrets.enc"
    monkeypatch.setenv("RT_SECRETS_FILE", str(path))
    monkeypatch.setenv("RT_MASTER_KEY", key)
    monkeypatch.setattr(sec, "keyring_get_master_key", lambda: None)
    sec._reset_for_tests()
    yield path, key
    sec._reset_for_tests()


def test_encrypt_decrypt_roundtrip(store_env):
    path, _ = store_env
    store = EncryptedFileSecretStore(path)
    store.set("OPENROUTER_API_KEY", SECRET)
    store.set("RT_TELEGRAM_BOT_TOKEN", "123456:telegram-token-abc")

    raw = path.read_text(encoding="utf-8")
    assert SECRET not in raw and "telegram-token" not in raw
    assert json.loads(raw)["version"] == 1

    fresh = EncryptedFileSecretStore(path)
    assert fresh.get("OPENROUTER_API_KEY") == SECRET
    assert fresh.list_names() == ["OPENROUTER_API_KEY", "RT_TELEGRAM_BOT_TOKEN"]
    assert set(fresh.metadata()["OPENROUTER_API_KEY"]) == {"updated_at"}
    assert fresh.delete("OPENROUTER_API_KEY") is True
    assert fresh.delete("OPENROUTER_API_KEY") is False
    assert fresh.get("OPENROUTER_API_KEY") is None


@pytest.mark.skipif(sys.platform == "win32", reason="permessi POSIX")
def test_file_permissions_are_600(store_env):
    path, _ = store_env
    EncryptedFileSecretStore(path).set("X_API_KEY", SECRET)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert not [p for p in path.parent.iterdir() if p.name.endswith(".tmp")]


def test_wrong_key_gives_clear_error_without_values(store_env):
    path, _ = store_env
    EncryptedFileSecretStore(path).set("X_API_KEY", SECRET)
    other = generate_master_key()
    with pytest.raises(SecretStoreError) as exc:
        EncryptedFileSecretStore(path, master_key=other).get("X_API_KEY")
    msg = str(exc.value)
    assert "chiave master" in msg
    assert SECRET not in msg and other not in msg


def test_corrupted_file(store_env):
    path, key = store_env
    EncryptedFileSecretStore(path).set("X_API_KEY", SECRET)
    path.write_text("{non json", encoding="utf-8")
    with pytest.raises(SecretStoreError, match="danneggiato"):
        EncryptedFileSecretStore(path).get("X_API_KEY")
    envelope = {"version": 1, "cipher": "fernet", "token": "gAAAAA-alterato"}
    path.write_text(json.dumps(envelope), encoding="utf-8")
    with pytest.raises(SecretStoreError) as exc:
        EncryptedFileSecretStore(path).get("X_API_KEY")
    assert key not in str(exc.value)


def test_invalid_master_key_format(tmp_path):
    with pytest.raises(SecretStoreError, match="non valida") as exc:
        EncryptedFileSecretStore(tmp_path / "s.enc", master_key="corta").set("A", "valore-lungo")
    assert "corta" not in str(exc.value)


def test_missing_master_key_explains_how_to_fix(store_env, monkeypatch):
    path, _ = store_env
    EncryptedFileSecretStore(path).set("X_API_KEY", SECRET)
    monkeypatch.delenv("RT_MASTER_KEY")
    with pytest.raises(SecretStoreError, match="RT_MASTER_KEY"):
        EncryptedFileSecretStore(path).get("X_API_KEY")


def test_master_key_from_keyring(store_env, monkeypatch):
    path, key = store_env
    EncryptedFileSecretStore(path).set("X_API_KEY", SECRET)
    monkeypatch.delenv("RT_MASTER_KEY")
    monkeypatch.setattr(sec, "keyring_get_master_key", lambda: key)
    assert EncryptedFileSecretStore(path).get("X_API_KEY") == SECRET


def test_rotation_with_multifernet(store_env, monkeypatch):
    path, old = store_env
    store = EncryptedFileSecretStore(path)
    store.set("X_API_KEY", SECRET)
    new = generate_master_key()
    store.rotate(new)
    with pytest.raises(SecretStoreError):
        EncryptedFileSecretStore(path, master_key=old).get("X_API_KEY")
    assert EncryptedFileSecretStore(path, master_key=new).get("X_API_KEY") == SECRET
    # Durante la transizione "nuova,vecchia" legge tutto.
    assert EncryptedFileSecretStore(path, master_key=f"{new},{old}").get("X_API_KEY") == SECRET


def test_env_store_is_read_only(monkeypatch):
    monkeypatch.setenv("SOME_API_KEY", " valore ")
    store = EnvSecretStore()
    assert store.get("SOME_API_KEY") == "valore"
    with pytest.raises(SecretStoreError):
        store.set("SOME_API_KEY", "x")


# ---------------------------------------------------------------------------
# Priorità: ambiente esplicito > store cifrato > .env
# ---------------------------------------------------------------------------

@pytest.fixture
def credential(monkeypatch):
    GLOBAL_CREDENTIALS.register(CredentialRef(name="c1test", provider="openrouter", env_var="C1TEST_API_KEY"))
    monkeypatch.delenv("C1TEST_API_KEY", raising=False)
    yield "C1TEST_API_KEY"
    os.environ.pop("C1TEST_API_KEY", None)


def test_without_store_everything_works_as_before(tmp_path, monkeypatch, credential):
    monkeypatch.setenv("RT_SECRETS_FILE", str(tmp_path / "config" / "secrets.enc"))
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    monkeypatch.setattr(sec, "keyring_get_master_key", lambda: pytest.fail("portachiavi interrogato"))
    sec._reset_for_tests()
    env = tmp_path / ".env"
    env.write_text(f"{credential}=da-dotenv-12345\n", encoding="utf-8")
    load_env_file(str(env))
    assert GLOBAL_CREDENTIALS.get_api_key("c1test") == "da-dotenv-12345"


def test_store_beats_dotenv(tmp_path, store_env, credential, caplog):
    path, _ = store_env
    EncryptedFileSecretStore(path).set(credential, "da-store-12345")
    env = tmp_path / ".env"
    env.write_text(f"{credential}=da-dotenv-12345\n", encoding="utf-8")
    load_env_file(str(env), override=True)
    assert GLOBAL_CREDENTIALS.get_api_key("c1test") == "da-store-12345"
    assert sec.source_of(credential) == "store"
    # Una seconda override=True (come fa rt.cli.main) non riporta il valore di .env.
    load_env_file(str(env), override=True)
    assert os.environ[credential] == "da-store-12345"


def test_explicit_env_beats_store(tmp_path, store_env, credential, monkeypatch):
    path, _ = store_env
    EncryptedFileSecretStore(path).set(credential, "da-store-12345")
    monkeypatch.setenv(credential, "esportata-a-mano")
    load_env_file(str(tmp_path / "manca.env"))
    assert GLOBAL_CREDENTIALS.get_api_key("c1test") == "esportata-a-mano"


def test_store_updates_are_picked_up(tmp_path, store_env, credential):
    path, _ = store_env
    store = EncryptedFileSecretStore(path)
    store.set(credential, "primo-valore-123")
    load_env_file(str(tmp_path / "manca.env"))
    assert os.environ[credential] == "primo-valore-123"
    store.set(credential, "secondo-valore-456")
    load_env_file(str(tmp_path / "manca.env"))
    assert os.environ[credential] == "secondo-valore-456"


def test_plaintext_dotenv_warns_once_when_store_exists(tmp_path, store_env, credential, caplog):
    path, _ = store_env
    EncryptedFileSecretStore(path).set("ALTRO_API_KEY", "altro-valore-123")
    env = tmp_path / ".env"
    env.write_text(f"{credential}=in-chiaro-12345\n", encoding="utf-8")
    with caplog.at_level(logging.WARNING, logger="rt.security.secrets"):
        load_env_file(str(env), override=True)
        load_env_file(str(env), override=True)
    warnings = [r for r in caplog.records if credential in r.getMessage()]
    assert len(warnings) == 1
    assert "rt secrets migrate" in warnings[0].getMessage()
    assert "in-chiaro-12345" not in caplog.text
    os.environ.pop("ALTRO_API_KEY", None)


def test_unreadable_store_keeps_dotenv_and_warns(tmp_path, store_env, credential, monkeypatch, caplog):
    path, _ = store_env
    EncryptedFileSecretStore(path).set(credential, "da-store-12345")
    monkeypatch.setenv("RT_MASTER_KEY", generate_master_key())
    env = tmp_path / ".env"
    env.write_text(f"{credential}=da-dotenv-12345\n", encoding="utf-8")
    with caplog.at_level(logging.WARNING, logger="rt.security.secrets"):
        load_env_file(str(env))
    assert os.environ[credential] == "da-dotenv-12345"
    assert "Segreti cifrati non caricati" in caplog.text


def test_sanitize_redacts_store_values(tmp_path, store_env):
    path, _ = store_env
    token = "987654:token-telegram-dallo-store"
    EncryptedFileSecretStore(path).set("RT_TELEGRAM_BOT_TOKEN", token)
    os.environ["RT_TELEGRAM_BOT_TOKEN"] = "test-disabled-token"
    sec._reset_for_tests()
    os.environ.pop("RT_TELEGRAM_BOT_TOKEN")
    load_env_file(str(tmp_path / "manca.env"))
    try:
        out = GLOBAL_CREDENTIALS.sanitize_secrets(f"errore https://api.telegram.org/bot{token}/send")
        assert token not in out and "[REDACTED]" in out
    finally:
        os.environ["RT_TELEGRAM_BOT_TOKEN"] = "test-disabled-token"


# ---------------------------------------------------------------------------
# Portachiavi macOS (/usr/bin/security), migrazione da keyring e cache
# ---------------------------------------------------------------------------

def _fake_mac_security(monkeypatch, initial=None):
    """Simula /usr/bin/security senza mai invocare il binario reale."""
    vault = dict(initial or {})
    calls = []

    def fake_run(cmd, input=None, **kwargs):
        calls.append((list(cmd), input, kwargs))
        assert cmd[0] == "/usr/bin/security"
        if cmd[1] == "find-generic-password":
            service = cmd[cmd.index("-s") + 1]
            account = cmd[cmd.index("-a") + 1]
            val = vault.get((service, account))
            if val is None:
                return subprocess.CompletedProcess(cmd, 44, "", "not found")
            return subprocess.CompletedProcess(cmd, 0, f"{val}\n", "")
        if cmd[1] == "-i":
            assert input is not None
            for line in input.splitlines():
                parts = line.split()
                if parts and parts[0] == "add-generic-password":
                    service = parts[parts.index("-s") + 1]
                    account = parts[parts.index("-a") + 1]
                    val = parts[parts.index("-w") + 1]
                    vault[(service, account)] = val
            return subprocess.CompletedProcess(cmd, 0, "", "")
        return subprocess.CompletedProcess(cmd, 1, "", "unsupported")

    monkeypatch.setattr(sec.subprocess, "run", fake_run)
    return vault, calls


def _fake_keyring_module(monkeypatch, initial=None, fail_delete=False):
    vault = dict(initial or {})
    calls = []
    mod = types.ModuleType("keyring")

    def get_password(service, user):
        calls.append(("get", service, user))
        return vault.get((service, user))

    def set_password(service, user, value):
        calls.append(("set", service, user))
        vault[(service, user)] = value

    def delete_password(service, user):
        calls.append(("delete", service, user))
        if fail_delete:
            raise RuntimeError("delete negata")
        vault.pop((service, user), None)

    mod.get_password = get_password
    mod.set_password = set_password
    mod.delete_password = delete_password
    monkeypatch.setitem(sys.modules, "keyring", mod)
    return vault, calls


def test_darwin_security_get_set_never_pass_key_in_args(monkeypatch, caplog):
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        vault, calls = _fake_mac_security(monkeypatch)
        _fake_keyring_module(monkeypatch)
        key = generate_master_key()

        sec.keyring_set_master_key(key)
        assert vault[("rt", "master_key_v2")] == key
        assert len(calls) == 2  # scrittura con -i + rilettura di verifica
        cmd, stdin_data, _kw = calls[0]
        assert calls[1][0][1] == "find-generic-password"
        assert cmd == ["/usr/bin/security", "-i"]
        assert key not in " ".join(cmd)
        assert stdin_data == f'add-generic-password -U -s rt -a master_key_v2 -l "RT" -w {key}\n'

        # Anche il formato con rotazione "nuova,vecchia" funziona su stdin.
        rotated = f"{generate_master_key()},{key}"
        sec.keyring_set_master_key(rotated)
        assert vault[("rt", "master_key_v2")] == rotated

        with caplog.at_level(logging.DEBUG, logger="rt.security.secrets"):
            got = sec.keyring_get_master_key()
        assert got == rotated
        get_cmd, get_in, _kw = calls[-1]
        assert get_cmd == ["/usr/bin/security", "find-generic-password", "-s", "rt", "-a", "master_key_v2", "-w"]
        assert get_in is None
        assert rotated not in caplog.text and key not in caplog.text
    finally:
        sec._reset_for_tests()


def test_darwin_security_errors(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    sec._reset_for_tests()
    try:
        monkeypatch.setattr(
            sec.subprocess,
            "run",
            lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, "", "err"),
        )
        _fake_keyring_module(monkeypatch)
        assert sec.keyring_get_master_key() is None
        with pytest.raises(SecretStoreError, match="RT_MASTER_KEY"):
            sec.keyring_set_master_key(generate_master_key())
    finally:
        sec._reset_for_tests()


def test_darwin_migrates_legacy_keyring_once_without_deleting_it(monkeypatch, caplog):
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        legacy_key = generate_master_key()
        mac_vault, mac_calls = _fake_mac_security(monkeypatch)
        kr_vault, kr_calls = _fake_keyring_module(
            monkeypatch,
            initial={("rt", "master_key"): legacy_key},
        )

        with caplog.at_level(logging.INFO, logger="rt.security.secrets"):
            first = sec.keyring_get_master_key()
        assert first == legacy_key
        assert mac_vault[("rt", "master_key_v2")] == legacy_key
        assert ("get", "rt", "master_key") in kr_calls
        # Niente cancellazione della vecchia voce: chiederebbe di nuovo la password.
        assert not any(c[0] == "delete" for c in kr_calls)
        assert "chiave master spostata nella nuova voce del portachiavi" in caplog.text
        assert legacy_key not in caplog.text
        # La voce vecchia resta, ma la seconda lettura usa solo master_key_v2.
        assert ("rt", "master_key") in kr_vault

        kr_calls.clear()
        mac_calls.clear()
        second = sec.keyring_get_master_key()
        assert second == legacy_key
        assert kr_calls == []
        assert len(mac_calls) == 1
    finally:
        sec._reset_for_tests()


def test_darwin_set_detects_silent_failure_of_security_i(monkeypatch):
    """`security -i` può uscire con 0 senza aver salvato: la rilettura lo scopre e la
    migrazione non perde la chiave vecchia."""
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        def fake_run(cmd, input=None, **kw):
            if cmd[1] == "-i":
                return subprocess.CompletedProcess(cmd, 0, "", "")  # finge successo, non salva
            return subprocess.CompletedProcess(cmd, 44, "", "not found")

        monkeypatch.setattr(sec.subprocess, "run", fake_run)
        legacy_key = generate_master_key()
        kr_vault, _ = _fake_keyring_module(monkeypatch, initial={("rt", "master_key"): legacy_key})
        with pytest.raises(SecretStoreError):
            sec.keyring_set_master_key(generate_master_key())
        assert sec.keyring_get_master_key() == legacy_key
        assert kr_vault[("rt", "master_key")] == legacy_key

        def stderr_run(cmd, input=None, **kw):
            return subprocess.CompletedProcess(cmd, 0, "", "SecKeychainItemCreateFromContent: errore")

        monkeypatch.setattr(sec.subprocess, "run", stderr_run)
        with pytest.raises(SecretStoreError):
            sec.keyring_set_master_key(generate_master_key())
    finally:
        sec._reset_for_tests()


def test_resolve_master_key_caches_and_invalidates(tmp_path, monkeypatch):
    from rt.services import secrets_service

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    path = tmp_path / "config" / "secrets.enc"
    monkeypatch.setenv("RT_SECRETS_FILE", str(path))
    sec._reset_for_tests()
    try:
        key = generate_master_key()
        vault, calls = _fake_mac_security(monkeypatch, initial={("rt", "master_key_v2"): key})
        _fake_keyring_module(monkeypatch)

        EncryptedFileSecretStore(path, master_key=key).set("X_API_KEY", SECRET)
        calls.clear()

        for _ in range(10):
            assert secrets_service.store(path).get("X_API_KEY") == SECRET
        assert len(calls) == 1

        # RT_MASTER_KEY continua a vincere sulla cache.
        other = generate_master_key()
        monkeypatch.setenv("RT_MASTER_KEY", other)
        assert sec.resolve_master_key() == other
        monkeypatch.delenv("RT_MASTER_KEY")
        assert sec.resolve_master_key() == key
        assert len(calls) == 1

        # keyring_set_master_key azzera la cache.
        key2 = generate_master_key()
        sec.keyring_set_master_key(key2)
        calls.clear()
        assert sec.resolve_master_key() == key2
        assert len(calls) == 1

        # rotate_key azzera la cache (anche senza passare da keyring_set_master_key).
        EncryptedFileSecretStore(path, master_key=key).rotate(key2)
        secrets_service.rotate_key(path, use_keyring=True)
        calls.clear()
        rotated_key = sec.resolve_master_key()
        assert rotated_key == vault[("rt", "master_key_v2")]
        assert rotated_key != key2
        assert len(calls) == 1

        # init_store azzera la cache anche con use_keyring=False.
        path2 = tmp_path / "config" / "secrets2.enc"
        secrets_service.init_store(path2, use_keyring=False)
        calls.clear()
        assert sec.resolve_master_key() == rotated_key
        assert len(calls) == 1

        # _reset_for_tests azzera la cache.
        sec._reset_for_tests()
        assert sec.resolve_master_key() == rotated_key
        assert len(calls) == 2
    finally:
        sec._reset_for_tests()


@pytest.mark.parametrize("platform", ["linux", "win32"])
def test_non_darwin_uses_keyring_unchanged(monkeypatch, platform):
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        kr_vault, kr_calls = _fake_keyring_module(monkeypatch)
        monkeypatch.setattr(
            sec.subprocess,
            "run",
            lambda *a, **kw: pytest.fail("subprocess.run non deve essere chiamato fuori da macOS"),
        )
        key = generate_master_key()
        sec.keyring_set_master_key(key)
        assert kr_vault == {("rt", "master_key"): key}
        assert sec.keyring_get_master_key() == key
        assert kr_calls == [("set", "rt", "master_key"), ("get", "rt", "master_key")]
    finally:
        sec._reset_for_tests()


def test_messages_cite_master_key_v2_on_darwin(tmp_path, monkeypatch):
    from rt.services import doctor_service

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    path = tmp_path / "config" / "secrets.enc"
    monkeypatch.setenv("RT_SECRETS_FILE", str(path))
    sec._reset_for_tests()
    try:
        _fake_mac_security(monkeypatch)
        _fake_keyring_module(monkeypatch)
        EncryptedFileSecretStore(path, master_key=generate_master_key()).initialize()

        with pytest.raises(SecretStoreError, match="master_key_v2"):
            EncryptedFileSecretStore(path).get("X")

        chk = doctor_service.check_secrets()
        assert chk.status == doctor_service.FAIL
        assert "master_key_v2" in chk.fix
    finally:
        sec._reset_for_tests()


def test_desktop_prepare_migrates_existing_secrets_once(tmp_path, monkeypatch):
    from rt import desktop
    from rt.services import data_service

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    data_dir = tmp_path / "data"
    (data_dir / "config").mkdir(parents=True)
    secrets_path = data_dir / "config" / "secrets.enc"
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RT_SECRETS_FILE", str(secrets_path))
    sec._reset_for_tests()
    try:
        legacy_key = generate_master_key()
        EncryptedFileSecretStore(secrets_path, master_key=legacy_key).set("OPENROUTER_API_KEY", SECRET)
        mac_vault, _mac_calls = _fake_mac_security(monkeypatch)
        kr_vault, _kr_calls = _fake_keyring_module(monkeypatch, initial={("rt", "master_key"): legacy_key})
        monkeypatch.setattr(data_service, "post_update", lambda say=print: True)

        assert desktop.prepare("4.3.12", lambda _m: None) is True
        assert mac_vault[("rt", "master_key_v2")] == legacy_key
        assert ("rt", "master_key") in kr_vault  # la vecchia voce resta: cancellarla farebbe chiedere di nuovo
    finally:
        sec._reset_for_tests()


def test_make_sample_lesson_keyring_patch_still_prevents_keychain_calls(tmp_path, monkeypatch):
    from scripts import make_sample_lesson

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        monkeypatch.setattr(
            sec.subprocess,
            "run",
            lambda *a, **kw: pytest.fail("portachiavi /usr/bin/security interrogato"),
        )
        with mock.patch("rt.security.secrets.keyring_get_master_key", return_value=None):
            assert sec.resolve_master_key() is None
            out = tmp_path / "sample.rt"
            built = make_sample_lesson.build_sample_lesson(str(out), screenshot_dir=None)
            assert os.path.isfile(built)
    finally:
        sec._reset_for_tests()


def test_child_process_picks_up_store_updates_via_rt_store_injected(tmp_path, store_env, credential):
    path, key = store_env
    store = EncryptedFileSecretStore(path)
    store.set(credential, "chiave-vecchia-123")
    load_env_file(str(tmp_path / "manca.env"))
    assert os.environ[credential] == "chiave-vecchia-123"
    assert credential in os.environ.get(sec.STORE_INJECTED_ENV, "").split(",")

    # Aggiornamento nello store mentre un processo figlio ha già ereditato os.environ e RT_STORE_INJECTED.
    store.set(credential, "chiave-nuova-456")
    child_env = {**os.environ, "RT_SECRETS_FILE": str(path), "RT_MASTER_KEY": key}
    code = (
        "from rt.core.config import load_env_file\n"
        "from rt.llm.credentials import GLOBAL_CREDENTIALS, CredentialRef\n"
        f"GLOBAL_CREDENTIALS.register(CredentialRef(name='c1test', provider='openrouter', env_var={credential!r}))\n"
        f"load_env_file({str(tmp_path / 'manca.env')!r})\n"
        "print(GLOBAL_CREDENTIALS.get_api_key('c1test'))\n"
    )
    res = subprocess.run([sys.executable, "-c", code], env=child_env, capture_output=True, text=True, check=True)
    assert res.stdout.strip() == "chiave-nuova-456"


def test_worker_reloads_updated_store_before_job(tmp_path, store_env, credential, rt_db, monkeypatch):
    from rt.services import secrets_service
    from rt.services.jobs import DbJobQueue
    from rt.services.worker import JobOutcome, JobState, Worker

    path, _key = store_env
    store = EncryptedFileSecretStore(path)
    store.set(credential, "chiave-iniziale-111")
    monkeypatch.setenv(credential, "chiave-iniziale-111")
    monkeypatch.setenv(sec.STORE_INJECTED_ENV, credential)
    sec._reset_for_tests()

    # Simula salvataggio da un altro processo (es. API) con stessa lunghezza di chiave
    secrets_service.set_secret(credential, "chiave-cambiata-222", path=path)
    # Ripristina nell'ambiente del "worker" il valore vecchio ereditato e RT_STORE_INJECTED
    sec._reset_for_tests()
    monkeypatch.setenv(credential, "chiave-iniziale-111")
    monkeypatch.setenv(sec.STORE_INJECTED_ENV, credential)

    seen = []

    def handler(job, ctx):
        seen.append(GLOBAL_CREDENTIALS.get_api_key("c1test"))
        return JobOutcome(state=JobState.SUCCEEDED)

    queue = DbJobQueue(rt_db)
    queue.enqueue("dummy_secret_check", None, {})
    worker = Worker(queue, handlers={"dummy_secret_check": handler}, stt=None)
    done = worker.run(once=True)
    assert done == 1
    assert seen == ["chiave-cambiata-222"]


def test_darwin_unreadable_v2_item_does_not_fall_back_to_legacy(monkeypatch):
    """Voce nuova presente ma non leggibile (sessione remota, portachiavi bloccato): niente
    ripiego sulla voce vecchia, che sovrascriverebbe la chiave giusta."""
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.delenv("RT_MASTER_KEY", raising=False)
    sec._reset_for_tests()
    try:
        calls = []

        def fake_run(cmd, input=None, **kw):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 36, "", "User interaction is not allowed.")

        monkeypatch.setattr(sec.subprocess, "run", fake_run)
        kr_vault, kr_calls = _fake_keyring_module(
            monkeypatch, initial={("rt", "master_key"): generate_master_key()})
        assert sec.keyring_get_master_key() is None
        assert kr_calls == []
        assert not any(c[1] == "-i" for c in calls)
    finally:
        sec._reset_for_tests()
