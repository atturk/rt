"""collaudo-ui.py - Prova l'interfaccia vera di RT come un utente e misura i tempi delle schermate.

Si collega alla finestra di RT (WebView2) tramite Chrome DevTools Protocol: RT va avviato con
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
(rilancia-rt-debug.ps1 lo fa). Poi, con il Python incluso in RT (che ha gia' Playwright):
    "%LOCALAPPDATA%\\Programs\\RT\\python\\python.exe" -I -u collaudo-ui.py [--giri 3] [--lezione 1] [--porta 9222] [--chat]

Per ogni passo: clic (o navigazione interna se il link non c'e'), poi aspetta che non ci siano piu'
richieste /api in corso per 600 ms e che l'elemento atteso sia visibile. Registra il tempo dal clic,
le richieste API del passo (con durata) e salva un CSV (ui-tempi.csv) nella sessione di misura attuale.
Nessuna azione distruttiva: solo navigazione, una domanda in chat (facoltativa, --chat), una ricerca.
Attenzione: una finestra nativa modale di RT (es. "Token copiato negli appunti", W45) blocca la pagina
e fa andare in timeout tutti i passi.
"""
import argparse, csv, json, os, statistics, sys, time
sys.stdout.reconfigure(encoding="utf-8")
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--porta", type=int, default=9222)
ap.add_argument("--giri", type=int, default=3)
ap.add_argument("--lezione", type=int, default=1)
ap.add_argument("--chat", action="store_true", help="manda anche una domanda alla chat (costa qualche decimo di centesimo)")
ap.add_argument("--uscita", default=os.path.expandvars(r"%USERPROFILE%\rt-collaudo"))
args = ap.parse_args()

sess_file = os.path.join(args.uscita, "sessione-attuale.txt")
out_dir = open(sess_file, encoding="utf-8-sig").read().strip() if os.path.exists(sess_file) else args.uscita
csv_path = os.path.join(out_dir, "ui-tempi.csv")
L = args.lezione


class Rete:
    """Tiene il conto delle richieste /api in corso e di quelle concluse durante un passo."""
    def __init__(self, page):
        self.pending, self.done, self.t0 = {}, [], {}
        page.on("request", self._req)
        page.on("requestfinished", self._fin)
        page.on("requestfailed", self._fin)

    def _req(self, r):
        if "/api/" in r.url:
            self.pending[id(r)] = r
            self.t0[id(r)] = time.perf_counter()

    def _fin(self, r):
        if id(r) in self.pending:
            del self.pending[id(r)]
            dt = (time.perf_counter() - self.t0.pop(id(r), time.perf_counter())) * 1000
            self.done.append((r.method, r.url.split("/api/v1")[-1].split("?")[0], round(dt)))

    def reset(self):
        self.done = []


def attendi(page, rete, atteso, t_start, timeout=60):
    """Aspetta: elemento atteso visibile + nessuna richiesta /api per 600 ms. Ritorna i secondi dal clic."""
    fine = time.perf_counter() + timeout
    visto = atteso is None
    quiet_since = None
    while time.perf_counter() < fine:
        if not visto:
            try:
                visto = page.locator(atteso).first.is_visible()
            except Exception:
                visto = False
        if rete.pending:
            quiet_since = None
        elif quiet_since is None:
            quiet_since = time.perf_counter()
        if visto and quiet_since and time.perf_counter() - quiet_since >= 0.6:
            return quiet_since - t_start, True
        page.wait_for_timeout(50)
    return time.perf_counter() - t_start, False


def vai(page, rete, nome, href=None, testo=None, atteso="main", azione=None):
    rete.reset()
    page.evaluate("window.scrollTo(0,0)")
    t0 = time.perf_counter()
    how = ""
    try:
        if azione:
            azione(); how = "azione"
        elif href and page.locator(f'a[href="{href}"]').count():
            page.locator(f'a[href="{href}"]').first.click(); how = "clic link"
        elif testo and page.get_by_role("link", name=testo).count():
            page.get_by_role("link", name=testo).first.click(); how = "clic testo"
        elif testo and page.get_by_role("button", name=testo).count():
            page.get_by_role("button", name=testo).first.click(); how = "clic pulsante"
        elif href:
            page.evaluate("h => { history.pushState({}, '', h); dispatchEvent(new PopStateEvent('popstate')); }", href)
            how = "navigazione interna"
    except Exception as e:
        how = f"errore clic: {e}"
    secs, ok = attendi(page, rete, atteso, t0)
    lente = sorted(rete.done, key=lambda x: -x[2])[:3]
    print(f"{time.strftime('%H:%M:%S')} {nome:<28} {secs:6.2f} s {'OK' if ok else 'TIMEOUT'} [{how}] "
          + "; ".join(f"{m} {u} {d} ms" for m, u, d in lente))
    return {"ora": time.strftime("%Y-%m-%d %H:%M:%S"), "passo": nome, "secondi": round(secs, 3), "ok": ok,
            "modo": how, "richieste": len(rete.done), "piu_lente": json.dumps(lente, ensure_ascii=False)}


with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{args.porta}")
    pages = [pg for c in browser.contexts for pg in c.pages if ":8765" in pg.url]
    if not pages:
        sys.exit("Pagina di RT non trovata sulla porta di debug")
    page = pages[0]
    page.bring_to_front()
    rete = Rete(page)
    righe = []
    for giro in range(1, args.giri + 1):
        print(f"--- giro {giro}")
        passi = [
            ("Lezioni (elenco)", dict(href="/", testo="Lezioni", atteso="text=/Introduzione|Struttura|PATOLOGIA|Patologia/i")),
            ("Apri lezione", dict(href=f"/lezioni/{L}", atteso="h1")),
            ("Studio", dict(href=f"/studio/lezione/{L}", testo="Studia", atteso="main")),
            ("Ripasso", dict(href=f"/lezioni/{L}/recall", testo="Ripasso", atteso="main")),
            ("Domande della lezione", dict(href=f"/lezioni/{L}/recall/domande", atteso="main")),
            ("Calendario", dict(href="/calendario", atteso="main")),
            ("Impostazioni", dict(href="/impostazioni", atteso="h1, h2")),
            ("Impostazioni > Avanzate", dict(href="/impostazioni/avanzate", atteso="text=/Avanzate/i")),
            ("Ritorno alla lezione", dict(href=f"/lezioni/{L}", atteso="h1")),
        ]
        for nome, kw in passi:
            r = vai(page, rete, nome, **kw); r["giro"] = giro; righe.append(r)
        # ricerca nell'elenco
        def cerca():
            page.evaluate("h => { history.pushState({}, '', h); dispatchEvent(new PopStateEvent('popstate')); }", "/")
            page.wait_for_timeout(300)
            box = page.get_by_placeholder("Cerca")
            box.fill("aneurisma")
        r = vai(page, rete, "Ricerca 'aneurisma'", azione=cerca, atteso=None); r["giro"] = giro; righe.append(r)
        if args.chat and giro == 1:
            def chat():
                page.evaluate("h => { history.pushState({}, '', h); dispatchEvent(new PopStateEvent('popstate')); }", f"/studio/lezione/{L}")
                page.wait_for_timeout(1500)
                # la chat sta nel menu "Strumenti" della barra dello Studio
                if not page.get_by_role("button", name="Chat").first.is_visible():
                    page.get_by_role("button", name="Strumenti").first.click()
                page.get_by_role("button", name="Chat").first.click()
                box = page.locator("textarea, [contenteditable=true]").last
                box.wait_for(state="visible", timeout=10000)
                box.fill("In una riga: cos'e' un ematoma intramurale?")
                box.press("Enter")
            r = vai(page, rete, "Chat dello Studio", azione=chat, atteso=None); r["giro"] = giro; righe.append(r)

    nuovo = not os.path.exists(csv_path)
    with open(csv_path, "a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["ora", "giro", "passo", "secondi", "ok", "modo", "richieste", "piu_lente"])
        if nuovo:
            w.writeheader()
        w.writerows(righe)
    print("--- riepilogo (mediana / massimo, secondi)")
    for nome in dict.fromkeys(r["passo"] for r in righe):
        v = [r["secondi"] for r in righe if r["passo"] == nome]
        print(f"{nome:<28} {statistics.median(v):6.2f} / {max(v):6.2f}  ({len(v)} misure)")
    print("CSV:", csv_path)
