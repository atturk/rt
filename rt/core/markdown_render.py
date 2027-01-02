"""Markdown → HTML sicuro per documento, anteprima e modifica, con le formule lasciate intatte.

Senza protezione CommonMark rovina il LaTeX prima che la SPA lo veda: `$a_1 * b_2$` diventa
corsivo e `\\(x\\)` perde le barre (sono escape). La regola inline qui sotto riconosce le
formule delimitate e le passa come testo semplice (escapato dal renderer), così la SPA le
trova integre in un unico nodo di testo.
"""

import re
from typing import Iterator

from markdown_it import MarkdownIt

_PAIRS = (("$$", "$$"), ("\\[", "\\]"), ("\\(", "\\)"))


def _dollar_end(src: str, start: int) -> int:
    """Fine (esclusa) di una formula `$...$` che apre in start, o -1. Regole come Pandoc:
    dopo il `$` di apertura niente spazio, prima di quello di chiusura niente spazio e dopo
    niente cifra; così "costa 5$ e 10$" o "$5 e $10" restano testo."""
    if start + 1 >= len(src) or src[start + 1].isspace() or src[start + 1] == "$":
        return -1
    pos = start + 1
    while True:
        pos = src.find("$", pos)
        if pos < 0 or "\n" in src[start:pos]:
            return -1
        before = src[pos - 1]
        after = src[pos + 1] if pos + 1 < len(src) else ""
        if not before.isspace() and before != "\\" and not after.isdigit():
            return pos + 1
        pos += 1


def _math_inline(state, silent: bool) -> bool:
    src, pos = state.src, state.pos
    end = -1
    for opening, closing in _PAIRS:
        if src.startswith(opening, pos):
            found = src.find(closing, pos + len(opening))
            if found > pos + len(opening):
                end = found + len(closing)
            break
    else:
        if src[pos] == "$":
            end = _dollar_end(src, pos)
    if end < 0:
        return False
    if not silent:
        token = state.push("text", "", 0)
        token.content = src[pos:end]
    state.pos = end
    return True


def _math_end(src: str, pos: int) -> int:
    for opening, closing in _PAIRS:
        if src.startswith(opening, pos):
            found = src.find(closing, pos + len(opening))
            return found + len(closing) if found > pos + len(opening) else -1
    return _dollar_end(src, pos) if src[pos] == "$" else -1


_FENCE = re.compile(r"[\s>]*(`{3,}|~{3,})")


def _is_delimiter(line: str) -> bool:
    return "|" in line and "-" in line and not line.strip(" \t>|:-")


def _table_lines(lines: list) -> Iterator[int]:
    """Righe delle tabelle: intestazione, riga dei trattini (saltata) e tutto fino alla riga vuota."""
    fence, i = "", 0
    while i < len(lines):
        opening = _FENCE.match(lines[i])
        if opening and (not fence or opening[1].startswith(fence)):
            fence = "" if fence else opening[1]
        elif not fence and "|" in lines[i] and i + 1 < len(lines) and _is_delimiter(lines[i + 1]):
            yield i
            i += 2
            while i < len(lines) and lines[i].strip(" \t>"):
                yield i
                i += 1
            continue
        i += 1


def _protect_table_math(markdown: str) -> str:
    """Nelle righe di tabella un `|` dentro una formula (`$|x|$`) chiuderebbe la cella:
    diventa `\\vert` (e `\\|` diventa `\\Vert`), che KaTeX disegna uguale."""
    lines = markdown.split("\n")
    for i in _table_lines(lines):
        line = lines[i]
        out, pos = [], 0
        while pos < len(line):
            end = _math_end(line, pos) if line[pos] in "$\\" else -1
            if end < 0:
                # `\\$` è un dollaro scritto apposta: non apre una formula.
                step = 2 if line[pos] == "\\" else 1
                out.append(line[pos:pos + step])
                pos += step
                continue
            out.append(line[pos:end].replace("\\|", "\\Vert{}").replace("|", "\\vert{}"))
            pos = end
        lines[i] = "".join(out)
    return "\n".join(lines)


def _table_open(self, tokens, idx, options, env) -> str:
    return '<div class="rt-table-wrap">' + self.renderToken(tokens, idx, options, env)


def _table_close(self, tokens, idx, options, env) -> str:
    return self.renderToken(tokens, idx, options, env) + "</div>\n"


def markdown_parser(*, tables: bool = False) -> MarkdownIt:
    """tables=True accende le tabelle GFM: chat e documento della lezione (pagina e PDF)."""
    # html=False: l'HTML grezzo del Markdown viene escapato, quindi l'output è sicuro.
    md = MarkdownIt("commonmark", {"html": False})
    md.inline.ruler.before("escape", "rt_math", _math_inline)
    if tables:
        md.enable("table")
        md.add_render_rule("table_open", _table_open)
        md.add_render_rule("table_close", _table_close)
    return md


def table_source(markdown: str) -> str:
    """Il Markdown da dare a markdown_parser(tables=True)."""
    return _protect_table_math(markdown)


def render_markdown(markdown: str, *, tables: bool = False) -> str:
    if tables:
        markdown = table_source(markdown)
    return markdown_parser(tables=tables).render(markdown)
