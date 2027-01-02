"""Le formule arrivano alla SPA intatte: niente corsivo dentro $...$ e barre di \\( \\) conservate."""
import pytest

from rt.core.markdown_render import render_markdown


@pytest.mark.parametrize("source, expected", [
    ("$a_1 * b_2 * c$", "<p>$a_1 * b_2 * c$</p>"),
    (r"\(x_1 * y_2\)", r"<p>\(x_1 * y_2\)</p>"),
    (r"\[a_b * c_d\]", r"<p>\[a_b * c_d\]</p>"),
    ("$$\\frac{a_1}{b_2} * c$$", "<p>$$\\frac{a_1}{b_2} * c$$</p>"),
    ("$x<y$", "<p>$x&lt;y$</p>"),
])
def test_math_is_left_untouched(source, expected):
    assert render_markdown(source).strip() == expected


@pytest.mark.parametrize("source, expected", [
    ("costa 5$ e _10$_", "<p>costa 5$ e <em>10$</em></p>"),
    ("da $5 a $10 *circa*", "<p>da $5 a $10 <em>circa</em></p>"),
    (r"prezzo \$3", "<p>prezzo $3</p>"),
])
def test_prices_are_not_math_and_markdown_still_works(source, expected):
    assert render_markdown(source).strip() == expected


def test_raw_html_stays_escaped():
    assert "<script>" not in render_markdown("<script>alert(1)</script> $x$")


def test_tables_render_wrapped_only_when_asked():
    from rt.core.markdown_render import render_markdown

    md = "| Lipoproteina | Sede |\n|---|:---:|\n| **VLDL** | fegato |\n"
    html = render_markdown(md, tables=True)
    assert '<div class="rt-table-wrap"><table>' in html
    assert "<th>Lipoproteina</th>" in html
    assert '<td style="text-align:center">fegato</td>' in html
    assert "<strong>VLDL</strong>" in html
    assert "<table>" not in render_markdown(md)


def test_chat_table_pipes_inside_math_do_not_split_cells():
    from rt.core.markdown_render import render_markdown

    md = "| A | B |\n|---|---|\n| $|x|$ e \\(\\|v\\|\\) | 5$ |\n"
    html = render_markdown(md, tables=True)
    assert "<td>$\\vert{}x\\vert{}$ e \\(\\Vert{}v\\Vert{}\\)</td>" in html
    assert "<td>5$</td>" in html
    # Fuori dalle tabelle le formule restano come sono.
    assert "$|x|$" in render_markdown("testo $|x|$", tables=True)


@pytest.mark.parametrize("source", [
    "$|x|$ e \\(|v|\\) nel testo",
    "| x | senza riga dei trattini $|a|$",
    "|x| = x se $|x|$ è positivo",
    "$$\n|a| = \\begin{cases} a \\\\ -a \\end{cases}\n$$",
    "```\n| $|a|$ | b |\n|---|---|\n```",
    "Titolo con | barra\n---\n\n- uno | due\n- tre",
])
def test_text_without_tables_is_the_same_with_tables_on(source):
    assert render_markdown(source, tables=True) == render_markdown(source)


def test_table_without_outer_pipes_and_escaped_dollar():
    html = render_markdown("Norma $|v|$ | Prezzo\n--- | ---\n$|x|$ | \\$5 | \n", tables=True)
    assert "<th>Norma $\\vert{}v\\vert{}$</th>" in html
    assert "<td>$\\vert{}x\\vert{}$</td>" in html and "<td>$5</td>" in html
