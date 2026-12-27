"""
tests.test_encoding
Test per la gestione corretta dell'encoding UTF-8 e risoluzione mojibake in tutte le fasi:
- Modulo rt.core.encoding
- Sanitizzazione strutture dati
- apply_decisions_to_draft
- Scrittura atomica dei markdown
"""

import os
import tempfile
from rt.core.encoding import fix_mojibake, sanitize_text, sanitize_object_encoding
from rt.core.models import Draft, DraftUnit, DecisionLedger, ReviewDecision, ScienceIssue, ScienceType, ScienceSeverity
from rt.pipeline.ledger import apply_decisions_to_draft
from rt.pipeline.build import _atomic_write_text


import unittest


class TestEncoding(unittest.TestCase):
    def test_fix_mojibake_basic(self):
        cases = [
            ("per catene piÃ¹ lunghe l'attivazione citosolica Ã¨ seguita", "per catene più lunghe l'attivazione citosolica è seguita"),
            ("attivitÃ\xa0 dei trigliceridi", "attività dei trigliceridi"),
            ("poichÃ© Ã¨ cosÃ¬", "poiché è così"),
            ("realtÃ\xa0 del fenomeno", "realtà del fenomeno"),
            ("puÃ² contribuire", "può contribuire"),
            ("già perfetto con è, é, à, ò, ù", "già perfetto con è, é, à, ò, ù"),
            ("💡 Correzione: piÃ¹ Ã¨ bello 🔬", "💡 Correzione: più è bello 🔬"),
        ]
        for inp, expected in cases:
            self.assertEqual(fix_mojibake(inp), expected, f"Failed on '{inp}'")

    def test_sanitize_object_encoding(self):
        data = {
            "title": "Biochimica piÃ¹ avanzata",
            "units": [
                {"content": "la quota Ã¨ del 25%"},
                {"notes": ["in realtÃ\xa0 varia", "già corretto"]}
            ]
        }
        cleaned = sanitize_object_encoding(data)
        self.assertEqual(cleaned["title"], "Biochimica più avanzata")
        self.assertEqual(cleaned["units"][0]["content"], "la quota è del 25%")
        self.assertEqual(cleaned["units"][1]["notes"][0], "in realtà varia")
        self.assertEqual(cleaned["units"][1]["notes"][1], "già corretto")

    def test_apply_decisions_to_draft_heals_mojibake(self):
        unit = DraftUnit(
            unit_id="1.1",
            title="Mobilizzazione dei lipidi",
            start_segment_id="seg_000001",
            end_segment_id="seg_000010",
            source_segment_ids=["seg_000001"],
            content="La quota del glicerolo Ã¨ circa il 25%. Per catene piÃ¹ lunghe l'attivazione citosolica Ã¨ seguita dal trasporto."
        )
        draft = Draft(schema_version="1.0", lesson_id="test", units=[unit])

        sci_issue = ScienceIssue(
            id="sci_000001",
            type=ScienceType.ERR_CONCETTUALE,
            severity=ScienceSeverity.MEDIUM,
            unit_id="1.1",
            segment_id="seg_000001",
            claim="La quota del glicerolo Ã¨ circa il 25%.",
            reason="La quota non Ã¨ fissa.",
            suggested_fix="La quota puÃ² variare notevolmente."
        )

        ledger = DecisionLedger(
            schema_version="1.0",
            decisions=[
                ReviewDecision(
                    issue_id="sci_000001",
                    decision="accepted",
                    resolved_text="La quota puÃ² variare notevolmente.",
                    resolved_by="user",
                    timestamp="2026-09-06T00:00:00"
                )
            ]
        )

        resolved_draft = apply_decisions_to_draft(draft, ledger, science_issues=[sci_issue])
        res_content = resolved_draft.units[0].content

        self.assertIn("La quota può variare notevolmente.", res_content)
        self.assertNotIn("piÃ¹", res_content)
        self.assertNotIn("Ã¨", res_content)
        self.assertIn("più", res_content)
        self.assertIn("è", res_content)

    def test_atomic_write_text_sanitizes_mojibake(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            out_file = os.path.join(tmpdir, "test.md")
            raw_text = "# Titolo\n\nPer catene piÃ¹ lunghe l'attivazione citosolica Ã¨ seguita.\n"
            _atomic_write_text(out_file, raw_text)
            with open(out_file, "r", encoding="utf-8") as f:
                read_back = f.read()
            self.assertNotIn("piÃ¹", read_back)
            self.assertNotIn("Ã¨", read_back)
            self.assertIn("più", read_back)
            self.assertIn("è", read_back)


def test_latex_commands_eaten_by_json_escapes_are_repaired():
    import json
    from rt.core.encoding import repair_latex_escapes, sanitize_llm_output, sanitize_object_encoding
    raw = r'{"c": "$$\\sum_v\frac{|S_v|}{|S|}$$, $\beta$, $\theta$, $x\neq y$\nPoi\ttab\nne"}'
    content = json.loads(raw)["c"]
    assert "\x0c" in content and "\x08" in content
    # sanitize_object_encoding senza repair_latex non tocca i comandi LaTeX
    plain = sanitize_object_encoding({"c": content})["c"]
    assert "\\sum_v" in plain
    # sanitize_llm_output invece ripara le formule
    fixed = sanitize_llm_output({"c": content})["c"]
    assert fixed == "$$\\sum_v\\frac{|S_v|}{|S|}$$, $\\beta$, $\\theta$, $x\\neq y$\nPoi\ttab\nne"
    # a capo e tab veri restano: "\nne" è una riga che comincia con "ne", non \ne.
    assert repair_latex_escapes("riga\nuna\tvolta") == "riga\nuna\tvolta"


def test_latex_formula_repairs_and_invalid_commands():
    from rt.core.encoding import repair_latex_escapes
    # 1. "($\trm{RTX}$)" diventa "($\mathrm{RTX}$)"
    assert repair_latex_escapes("($\trm{RTX}$)") == "($\\mathrm{RTX}$)"
    assert repair_latex_escapes("($\\rm{RTX}$)") == "($\\mathrm{RTX}$)"
    assert repair_latex_escapes("($\\textrm{RTX}$)") == "($\\mathrm{RTX}$)"

    # 2. \theta, \frac, \nabla e \rho rovinati vengono riparati sia dentro che fuori
    # Rovinati da JSON: \t + heta, \x0c + rac, \n + abla, \r + ho
    assert repair_latex_escapes("$\\theta + \frac{1}{2} + \nabla + \rho$") == "$\\theta + \\frac{1}{2} + \\nabla + \\rho$"
    assert repair_latex_escapes("formula: \theta, \frac, \nabla, \rho") == "formula: \\theta, \\frac, \\nabla, \\rho"

    # 3. un TAB fuori dalle formule resta TAB
    assert repair_latex_escapes("colonna 1\tcolonna 2") == "colonna 1\tcolonna 2"

    # 4. un testo senza formule non cambia
    plain = "Testo accademico normale senza alcuna formula o comando."
    assert repair_latex_escapes(plain) == plain

    # 5. Comandi \m mangiati: athrm{, athbf{, athit{, athcal{, athbb{, athsf{
    assert repair_latex_escapes("$athrm{Ca^{2+}}$") == "$\\mathrm{Ca^{2+}}$"
    assert repair_latex_escapes("$athbf{v} + athit{x} + athcal{O} + athbb{R} + athsf{S}$") == "$\\mathbf{v} + \\mathit{x} + \\mathcal{O} + \\mathbb{R} + \\mathsf{S}$"
    # Se già corretti o preceduti da lettera non vengono toccati
    assert repair_latex_escapes("$\\mathrm{Ca^{2+}}$") == "$\\mathrm{Ca^{2+}}$"
    assert repair_latex_escapes("$pathrm{test}$") == "$pathrm{test}$"
    # "\u0000athrm" dal modello (barra al posto del NUL, "m" persa): \athrm non esiste, torna \mathrm
    assert repair_latex_escapes("$\\athrm{test}$") == "$\\mathrm{test}$"
    # Fuori dalle formule non vengono toccati
    assert repair_latex_escapes("athrm{Ca^{2+}} fuori formula") == "athrm{Ca^{2+}} fuori formula"


def test_multiline_display_formulas_and_known_commands():
    from rt.core.encoding import repair_latex_escapes
    assert repair_latex_escapes("$$\na = b\n$$") == "$$\na = b\n$$"
    assert repair_latex_escapes("$\nabla$") == "$\\nabla$"
    assert repair_latex_escapes("$\rho$") == "$\\rho$"
    assert repair_latex_escapes("\nabla") == "\\nabla"
    assert repair_latex_escapes("\rho") == "\\rho"



def test_double_escaped_formulas_are_repaired():
    from rt.core.encoding import repair_latex_escapes
    # Gemini a volte fa l'escape JSON due volte: "\\mathrm" arriva con due barre.
    assert repair_latex_escapes(r"$\\mathrm{CaO_2} = 1{,}34 \\times \\mathrm{Hb}$") == r"$\mathrm{CaO_2} = 1{,}34 \times \mathrm{Hb}$"
    assert repair_latex_escapes(r"$$\\mathrm{A} \\\\ \\mathrm{B}$$") == r"$$\mathrm{A} \\ \mathrm{B}$$"
    # Un a-capo vero accanto a comandi con barra singola resta com'è.
    assert repair_latex_escapes(r"$\begin{cases} a \\ b \end{cases}$") == r"$\begin{cases} a \\ b \end{cases}$"
    assert repair_latex_escapes(r"$x \\\text{y}$") == r"$x \\\text{y}$"


def test_repair_llm_text_restores_broken_formulas_and_strips_c0():
    from rt.core.encoding import repair_llm_text
    # \frac -> \x0c + rac, \text -> \t + ext, \beta -> \x08 + eta, \rho -> \r + ho
    broken = "Formula $\x0crac{1}{2} + \text{ciao} + \x08eta + \rho$ e blocco $$\x0crac{a}{b}$$"
    assert repair_llm_text(broken) == r"Formula $\frac{1}{2} + \text{ciao} + \beta + \rho$ e blocco $$\frac{a}{b}$$"

    # Fuori dalle formule toglie C0 tranne \n e \t
    outside = "Prima\x00\x07\x08\x0c riga\n\tseconda riga"
    assert repair_llm_text(outside) == "Prima riga\n\tseconda riga"

    # Testo normale resta identico
    normal = "Risposta corretta: il pH resta costante tra 7,35 e 7,45.\n\tOttimo lavoro!"
    assert repair_llm_text(normal) == normal


def test_empty_inline_formula_does_not_become_unbalanced_display_delimiter():
    # Lezione di elettromagnetismo 2026-11-25: il modello ha scritto "$\u0000$"; tolto il NUL
    # restava "$$", che apriva una formula a blocco e rovinava tutto il resto della lezione.
    from rt.core.encoding import repair_llm_text
    text = "pulsazione angolare $\x00$ dalla relazione $T_0 = 2\\pi/\\omega_0$.\n\n$$\\Delta E = h f_0$$"
    assert repair_llm_text(text) == "pulsazione angolare  dalla relazione $T_0 = 2\\pi/\\omega_0$.\n\n$$\\Delta E = h f_0$$"
    assert sanitize_object_encoding({"c": text}, repair_latex=True)["c"].count("$$") == 2


def test_display_formula_does_not_cross_blank_line():
    from rt.core.encoding import MATH_REGEX
    text = "angolare $$ dalla relazione.\n\n$$\\Delta E$$\n\nTesto con\nnext riga"
    assert [m.group(0) for m in MATH_REGEX.finditer(text)] == ["$$\\Delta E$$"]


def test_control_char_in_place_of_backslash_restores_command():
    # Lezioni sull'Air (gpt-6-luna, 2026-10/11): "\u0000mathrm", "\u0005beta" nel JSON al posto
    # della barra. Il carattere di controllo veniva tolto e restava "mathrm{K^+}" scoperto.
    import json
    raw = r'{"t":"ioni $\u0000mathrm{K^+}$, $\u0005beta^0$, $\u0005geq 50$ e $\u0000athrm{CO_2}$; $\\times$"}'
    text = sanitize_object_encoding(json.loads(raw), repair_latex=True)["t"]
    assert text == r"ioni $\mathrm{K^+}$, $\beta^0$, $\geq 50$ e $\mathrm{CO_2}$; $\times$"


def test_bare_commands_inside_formula_get_backslash():
    from rt.core.encoding import repair_llm_text
    saved = "ioni $mathrm{K^+}$, talassemia $beta^0/beta^0$, $Q_{mathrm{cor}}$ e $frac{a}{b} times 2$"
    assert repair_llm_text(saved) == (
        r"ioni $\mathrm{K^+}$, talassemia $\beta^0/\beta^0$, $Q_{\mathrm{cor}}$ e $\frac{a}{b} \times 2$"
    )


def test_formula_repair_leaves_correct_text_and_formulas_alone():
    from rt.core.encoding import repair_llm_text
    unchanged = [
        # formule già corrette, anche con doppia barra legittima (a capo nelle matrici)
        r"$\mathrm{K^+}$ e $\beta^0$ e $$\frac{a}{b} \times \sqrt{2}$$",
        r"$$\begin{pmatrix} a & b \\ c & d \end{pmatrix}$$",
        # parole dentro \text{...} e \mathrm{...} restano parole
        r"$\text{beta test} + \mathrm{alpha}$",
        # nomi brevi o comuni nei pedici non sono toccati
        r"$T_{int}$, $x_{max}$, $a to b$, $p_m$, $pi r^2$, $E_{in}$",
        # parole intere che contengono un nome di comando
        r"$betacarotene + alphabet + timestamp$",
        # fuori dalle formule il testo non cambia, anche con le stesse parole
        "La beta talassemia e il mathrm del docente, times e frac{a}{b} fuori dalle formule.",
        "Costa 5$ e 10$, oppure da $5 a $10.",
    ]
    for text in unchanged:
        assert repair_llm_text(text) == text, text


def test_headings_to_bold_outside_code_blocks():
    """Titoli di una nota di testo (Estendi) → grassetto: nel testo delle unità sembrerebbero unità in più."""
    from rt.core.encoding import headings_to_bold

    text = "## Definizione\nTesto.\n### **Già grassetto** ###\n#hashtag resta\n```\n# commento\n```\n  # Rientrato"
    assert headings_to_bold(text).split("\n") == [
        "**Definizione**", "Testo.", "**Già grassetto**", "#hashtag resta", "```", "# commento", "```", "**Rientrato**",
    ]
    assert headings_to_bold("Nessun titolo") == "Nessun titolo"
