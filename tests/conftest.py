"""
tests/conftest.py
Fixture condivise per l'intera suite di test.
"""
import base64
import os

# Mai interrogare il portachiavi reale del sistema nei test (evita popup Keychain per master_key).
os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"
# Chiave Fernet di test valida impostata prima di ogni import di rt.
TEST_MASTER_KEY = base64.urlsafe_b64encode(b"rt-test-master-key-0123456789ab!").decode("ascii")
os.environ["RT_MASTER_KEY"] = TEST_MASTER_KEY

import pytest
from rt.llm.credentials import GLOBAL_CREDENTIALS, CredentialRef
from rt.core.config import RouteConfig, JobRoutingConfig
import rt.core.config
from hypothesis import settings as hypothesis_settings

# Test a proprietà (Hypothesis): in CI esempi fissi e nessun limite di tempo per esempio, così
# un runner lento o un seme sfortunato non fanno fallire una PR che non c'entra.
hypothesis_settings.register_profile("ci", derandomize=True, deadline=None)
if os.environ.get("CI"):
    hypothesis_settings.load_profile("ci")

ORIGINAL_BUILD_DEFAULT_JOBS = rt.core.config._build_default_jobs


@pytest.fixture(autouse=True, scope="session")
def _isolate_encrypted_secret_store(tmp_path_factory):
    """RT4-C1: load_env_file riversa in os.environ l'archivio cifrato config/secrets.enc.
    Sulla macchina di sviluppo quel file contiene le chiavi vere e la chiave master sta nel
    portachiavi: la suite punta RT_SECRETS_FILE a un percorso inesistente, così nessun test
    legge segreti reali né interroga il portachiavi. I test di rt.security usano il loro file."""
    # Stesso motore di trascrizione predefinito su Mac, Linux e Windows (vedi default_engine)
    os.environ["RT_DEFAULT_STT_ENGINE"] = "local"
    # Nessun test deve scaricare modelli reali da Hugging Face (i test di download usano mock)
    os.environ["HF_HUB_OFFLINE"] = "1"
    # Nessun test deve scaricare il vero macparakeet-cli da GitHub (i test usano un server finto locale)
    os.environ["RT_MACPARAKEET_OFFLINE"] = "1"
    # Nessun test deve scaricare il vero modello ONNX da GitHub (i test usano mock o server finto locale)
    os.environ["RT_ONNX_OFFLINE"] = "1"
    # Nessun test deve scaricare il vero LibreOffice da documentfoundation.org (i test usano server finto locale)
    os.environ["RT_LIBREOFFICE_OFFLINE"] = "1"
    # Nessun test deve scaricare l'elenco remoto dei modelli consigliati da GitHub
    os.environ["RT_RECOMMENDED_MODELS_OFFLINE"] = "1"
    # Nessun test deve avviare il download automatico dei componenti all'avvio dell'API
    os.environ["RT_COMPONENTS_AUTO"] = "0"
    # GET /api/v1/system/update non deve interrogare GitHub dai test (i test dell'updater
    # sostituiscono _get_json con le loro release finte)
    from rt.core import app_update

    def _no_network(url, timeout):
        raise app_update.urllib.error.URLError("rete disattivata nei test")
    app_update._get_json = _no_network
    import rt.llm.pricing
    rt.llm.pricing._OPENROUTER_DYNAMIC_FETCHED = True
    import subprocess
    real_subprocess_run = subprocess.run

    def _guarded_subprocess_run(*args, **kwargs):
        cmd = args[0] if args else kwargs.get("args")
        if (isinstance(cmd, (list, tuple)) and cmd and str(cmd[0]) == "/usr/bin/security") or (
            isinstance(cmd, str) and "/usr/bin/security" in cmd
        ):
            raise AssertionError("Mai eseguire il vero /usr/bin/security nei test: usa un subprocess finto.")
        return real_subprocess_run(*args, **kwargs)

    subprocess.run = _guarded_subprocess_run
    missing = tmp_path_factory.mktemp("secrets") / "absent-secrets.enc"
    previous = os.environ.get("RT_SECRETS_FILE")
    os.environ["RT_SECRETS_FILE"] = str(missing)
    os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"
    os.environ["RT_MASTER_KEY"] = TEST_MASTER_KEY
    yield
    subprocess.run = real_subprocess_run
    if previous is None:
        os.environ.pop("RT_SECRETS_FILE", None)
    else:
        os.environ["RT_SECRETS_FILE"] = previous


@pytest.fixture(autouse=True)
def _disable_real_telegram_notifications():
    """Impedisce che i test raggiungano il vero bot Telegram. rt/llm/credentials.py chiama
    load_env_file() senza percorso esplicito ovunque risolva una credenziale, caricando così
    il vero '.env' di sviluppo (incluse le credenziali Telegram reali) nell'ambiente del
    processo pytest — dopodiché qualunque test che esegua una pipeline anche solo in --mock
    (notify_build_completed/notify_issues_ready non controllano force_mock) manda messaggi
    reali nel gruppo Telegram reale. Un placeholder non-vuoto, non un unset: load_env_file
    usa load_dotenv(override=False), che riempie solo le variabili ASSENTI — un unset
    verrebbe quindi ripopolato dal vero '.env' alla primissima chiamata successiva.

    Scope di FUNZIONE (non di sessione): alcuni test chiamano rt.cli.main() direttamente
    (es. tests/test_free_tier_guard.py), la cui prima riga è load_env_file(override=True) —
    override=True ricarica INCONDIZIONATAMENTE il vero '.env' sopra queste variabili, per
    il resto della sessione pytest se il controllo fosse fatto una sola volta. Riapplicando
    il placeholder prima di OGNI test si richiude il buco indipendentemente da quale test
    lo apre e in che ordine i test vengono eseguiti."""
    os.environ["RT_TELEGRAM_BOT_TOKEN"] = "test-disabled-token"
    os.environ["RT_TELEGRAM_CHAT_ID"] = "0"
    # Telegram è spento di predefinito; i test del bot lo vogliono acceso (quelli dello
    # spento lo tolgono con monkeypatch)
    os.environ["RT_TELEGRAM_ENABLED"] = "1"


@pytest.fixture(autouse=True)
def _reset_dotenv_injected():
    """Le chiavi Telegram lette da .env in un test non devono cancellare quelle impostate a mano
    dal test successivo sullo stesso processo (rt.core.config._DOTENV_INJECTED è globale)."""
    from rt.core import config as config_mod
    config_mod._DOTENV_INJECTED.clear()
    yield
    config_mod._DOTENV_INJECTED.clear()


@pytest.fixture(autouse=True)
def _no_telegram_retry_wait(monkeypatch):
    """I nuovi tentativi Telegram dopo un errore di rete non aspettano nei test."""
    monkeypatch.setattr("rt.telegram.client.NETWORK_RETRY_DELAYS", (0.0, 0.0, 0.0))


@pytest.fixture(autouse=True)
def _isolate_data_dir(tmp_path_factory, monkeypatch):
    """RT4-G1: nessun test legge la cartella dati reale (~/.rt con config/, .env e rt.db):
    RT_DATA_DIR è tolta e la cartella dati predefinita punta a un percorso vuoto. I test della
    cartella dati impostano RT_DATA_DIR da sé."""
    monkeypatch.delenv("RT_DATA_DIR", raising=False)
    monkeypatch.setenv("RT_API_PORT", "65432")
    monkeypatch.setenv("RT_LAUNCH_AGENTS_DIR", str(tmp_path_factory.mktemp("launch-agents")))
    monkeypatch.setenv("RT_MACPARAKEET_MODELS_DIR", str(tmp_path_factory.mktemp("macparakeet-models")))
    # app.yml condivide RT_STT_MODELS_DIR (cache dei modelli) per tutto il job: lì starebbero anche
    # components.json e i lock, condivisi fra i test.
    monkeypatch.delenv("RT_STT_MODELS_DIR", raising=False)
    # i test usano macparakeet-cli finti nel PATH: l'app vera ignora quello di sistema (vedi find_macparakeet_binary)
    monkeypatch.setenv("RT_USE_SYSTEM_MACPARAKEET", "1")
    # Il controllo dei doppioni fa una chiamata in più al modello: i test che contano le chiamate
    # di generazione lo vedrebbero. Lo provano i suoi test, che lo riaccendono.
    monkeypatch.setenv("RT_RECALL_DUPLICATE_CHECK", "0")
    monkeypatch.setenv("RT_RECALL_GUESS_CHECK", "0")
    empty_data = str(tmp_path_factory.mktemp("no-data-dir"))
    monkeypatch.setattr("rt.core.paths.DEFAULT_DATA_DIR", empty_data)
    monkeypatch.setattr("rt.core.paths.PLATFORM_DATA_DIR", empty_data)


@pytest.fixture(autouse=True)
def _isolate_database(monkeypatch):
    """Nessun test tocca il database reale dell'utente (quello in <lessons_root>/.rt/rt.db
    della config della macchina): il DB è spento per default e i test del DB lo attivano
    con un URL temporaneo (fixture rt_db)."""
    from rt.db.engine import reset_database_cache
    monkeypatch.setenv("RT_DATABASE_URL", "off")
    reset_database_cache()
    yield
    reset_database_cache()


@pytest.fixture
def rt_db(tmp_path, monkeypatch):
    """Database SQLite su file in una cartella temporanea, migrato e attivo per il test."""
    from rt.db.engine import get_database, reset_database_cache
    url = "sqlite:///" + str(tmp_path / "db" / "rt.db")
    monkeypatch.setenv("RT_DATABASE_URL", url)
    reset_database_cache()
    db = get_database(create=True)
    assert db is not None
    return db


@pytest.fixture(autouse=True, scope="session")
def _register_standard_test_credentials():
    """Molti test esistenti costruiscono route con credential='openrouter'/'deepseek'/
    'google_1'/'google_2' assumendo che siano risolvibili, comportamento che prima di
    questo task era garantito da un default hardcoded in produzione (rt/llm/credentials.py).
    Quel default è stato rimosso deliberatamente (ogni provider richiede ora una
    dichiarazione esplicita 'credentials:' da parte dell'utente finale). Per non riscrivere
    decine di test che riguardano altro (retry, routing, telemetria) e non le credenziali,
    questa fixture ricrea la stessa disponibilità SOLO per la durata della suite di test,
    mai in codice di produzione."""
    for ref in [
        CredentialRef(name="openrouter", provider="openrouter", env_var="OPENROUTER_API_KEY"),
        CredentialRef(name="deepseek", provider="deepseek", env_var="DEEPSEEK_API_KEY"),
        CredentialRef(name="google_1", provider="google", env_var="GOOGLE_API_KEY_1"),
        CredentialRef(name="google_2", provider="google", env_var="GOOGLE_API_KEY_2"),
    ]:
        GLOBAL_CREDENTIALS.register(ref)


def _test_default_jobs():
    return {
        "outline": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=16384,
                timeout_seconds=240,
            )
        ),
        "rewrite": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=180,
            )
        ),
        "review": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=180,
            )
        ),
        "image_description": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=2048,
                timeout_seconds=120,
            )
        ),
        "image_unit_judge": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=180,
            )
        ),
        "recall_quiz": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=120,
            )
        ),
        "recall_mirata": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=120,
            )
        ),
        "recall_vasta": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=8192,
                timeout_seconds=120,
            )
        ),
        "recall_eval_mirata": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=4096,
                timeout_seconds=120,
            )
        ),
        "recall_eval_vasta": JobRoutingConfig(
            primary=RouteConfig(
                provider="deepseek",
                model="deepseek-v4-flash",
                base_url="https://api.deepseek.com",
                thinking=True,
                reasoning_effort="low",
                max_tokens=4096,
                timeout_seconds=180,
            )
        ),
    }


REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


@pytest.fixture(autouse=True)
def _isolate_load_config_from_ambient_repo_config(monkeypatch, tmp_path):
    """Una vera cartella config/ nella working directory di sviluppo (creata per l'uso
    reale di RT, come consigliato dal README) non deve mai influenzare i test che non la
    richiedono esplicitamente: altrimenti chiunque esegua 'pytest' dalla root del repo dopo
    aver configurato RT per uso reale otterrebbe risultati diversi da un checkout pulito
    (es. CI, dove config/ non esiste essendo in .gitignore). Sostituisce load_config, in
    ciascun modulo che lo importa a livello di modulo, con una versione che ignora
    l'auto-discovery su disco quando invocata senza un config_path esplicito e quando la
    working directory è la root del repository (dove risiede la cartella config/ reale di sviluppo),
    restituendo invece job di test predefiniti e operativi. Se un test ha effettuato un chdir su
    una tmp_path con una propria config/ controllata, carica quella normalmente.

    I 3 moduli di rt/ che importano load_config a livello di modulo:
    - rt/llm/client.py
    - rt/pipeline/review_asr.py
    - rt/pipeline/smoke_test.py
    più rt.core.config stesso (per gli import locali dinamici in rt/cli.py)."""
    import rt.core.config
    import rt.llm.client
    import rt.pipeline.review
    import rt.pipeline.smoke_test

    original_load_config = rt.core.config.load_config

    def patched_load_config(config_path=None):
        if config_path is not None:
            return original_load_config(config_path)
        if os.path.abspath(os.getcwd()) == REPO_ROOT:
            return rt.core.config.RTConfig(
                jobs=_test_default_jobs(),
                telegram={"state_dir": str(tmp_path / "telegram-state")},
            )
        return original_load_config(None)

    monkeypatch.setattr(rt.core.config, "load_config", patched_load_config)
    monkeypatch.setattr(rt.llm.client, "load_config", patched_load_config)
    monkeypatch.setattr(rt.pipeline.review, "load_config", patched_load_config)
    monkeypatch.setattr(rt.pipeline.smoke_test, "load_config", patched_load_config)



@pytest.fixture
def api_token(rt_db):
    """Token API valido per un DB temporaneo (RT4-E1)."""
    from rt.api.auth import reset_token
    return reset_token(rt_db)


@pytest.fixture
def api_client(api_token):
    """TestClient dell'API autenticato con Bearer."""
    from fastapi.testclient import TestClient
    from rt.api.app import create_app
    client = TestClient(create_app())
    client.headers["Authorization"] = f"Bearer {api_token}"
    return client


@pytest.fixture(autouse=True)
def _images_by_description(request, monkeypatch):
    """I test storici delle immagini descrivono e poi collocano dal testo (lettura "description");
    quelli col marker decision_reader usano il modello decisionale che guarda l'immagine."""
    if request.node.get_closest_marker("decision_reader"):
        return
    # Variabile d'ambiente, non monkeypatch: vale anche per la CLI lanciata in un sottoprocesso.
    monkeypatch.setenv("RT_IMAGES_READER", "description")
