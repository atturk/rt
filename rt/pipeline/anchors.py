"""Ritrovamento deterministico di citazioni, sempre nel solo testo passato."""
from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from difflib import SequenceMatcher
import re

from rt.core.models import Anchor

CONTEXT_SIZE = 40
FUZZY_THRESHOLD = 0.82
CORRECTION_CONTEXT_THRESHOLD = 0.70


@dataclass(frozen=True)
class Located:
    start: int
    end: int
    exact: bool


def make_anchor(text: str, start: int, end: int) -> Anchor:
    if not 0 <= start < end <= len(text):
        raise ValueError("Tratto vuoto o fuori dal testo")
    return Anchor(quote=text[start:end], prefix=text[max(0, start-CONTEXT_SIZE):start],
                  suffix=text[end:end+CONTEXT_SIZE], start=start, end=end)


def recalculate_anchor(anchor: Anchor, text: str) -> bool:
    """Ricalcola start ed end cercando la quote nel testo dell'unità."""
    if not anchor.quote:
        return False
    found = find_quote(text, anchor.quote)
    if found:
        anchor.start = found.start
        anchor.end = found.end
        anchor.needs_recalc = False
        return True
    return False


def _occurrences(text: str, quote: str):
    if quote:
        start = text.find(quote)
        while start >= 0:
            yield start, start + len(quote)
            start = text.find(quote, start + 1)


def _normalized(text: str):
    """Normalizza gli spazi conservando i limiti di ciascun carattere originale."""
    chars, starts, ends = [], [], []
    for match in re.finditer(r"\s+|\S", text):
        chars.append(" " if match.group().isspace() else match.group())
        starts.append(match.start())
        ends.append(match.end())
    return "".join(chars), starts, ends


def _spaced(text: str, quote: str):
    normalized, starts, ends = _normalized(text)
    needle = _normalized(quote)[0].strip()
    for start, end in _occurrences(normalized, needle):
        yield starts[start], ends[end-1]


def find_quote(text: str, quote: str) -> Located | None:
    for start, end in _occurrences(text, quote):
        return Located(start, end, True)
    for start, end in _spaced(text, quote):
        return Located(start, end, False)
    return None


NEAR_THRESHOLD = 0.95


def find_quote_near(text: str, quote: str) -> Located | None:
    """Come find_quote, ma accetta anche una citazione con qualche lettera sbagliata
    (refuso del modello): il tratto restituito è quello vero del testo."""
    found = find_quote(text, quote)
    if found or len(quote.strip()) < 20:
        return found
    seed = SequenceMatcher(None, text, quote, autojunk=False).find_longest_match(0, len(text), 0, len(quote))
    if seed.size < 8:
        return None
    base, size, best = seed.a - seed.b, len(quote), None
    for start in range(max(0, base - 3), base + 4):
        for end in range(start + size - 3, min(len(text), start + size + 3) + 1):
            if start < end:
                score = _similar(quote, text[start:end])
                if score >= NEAR_THRESHOLD and (best is None or score > best[0]):
                    best = (score, start, end)
    return Located(best[1], best[2], False) if best else None


def _similar(a: str, b: str) -> float:
    return SequenceMatcher(None, a, b, autojunk=False).ratio()


def _side_score(expected: str, actual: str, *, prefix: bool = False) -> float:
    near_size = min(12, len(expected))
    expected_near = expected[-near_size:] if prefix else expected[:near_size]
    actual_near = actual[-near_size:] if prefix else actual[:near_size]
    return (2 * _similar(expected_near, actual_near) + _similar(expected, actual)) / 3


def _context(anchor: Anchor, text: str, start: int, end: int) -> float:
    scores = []
    if anchor.prefix:
        scores.append(_side_score(anchor.prefix, text[max(0, start-len(anchor.prefix)):start], prefix=True))
    if anchor.suffix:
        scores.append(_side_score(anchor.suffix, text[end:end+len(anchor.suffix)]))
    return sum(scores) / len(scores) if scores else 0.0


def _extends_number(edge: str, original: str, current: str) -> bool:
    """Un numero intero nella selezione non può diventare parte di un altro numero."""
    return edge.isdigit() and bool(re.match(r"[.,]?\d", current)) and current != original


def locate_correction(anchor: Anchor, texts: dict[str, str]) -> tuple[str, Located] | None:
    """Cerca una citazione identica con contesto compatibile, senza risolvere i pari per distanza."""
    prefix = " ".join(anchor.prefix.split())
    suffix = " ".join(anchor.suffix.split())
    if re.search(r"\w", prefix + suffix):
        # La sola punteggiatura non conferma il contesto dell'altro lato.
        if not re.search(r"\w", prefix):
            prefix = ""
        if not re.search(r"\w", suffix):
            suffix = ""
    candidates = []
    for unit_id, text in texts.items():
        spans = list(_occurrences(text, anchor.quote))
        if not spans:
            continue
        normalized, starts, ends = _normalized(text)
        for start, end in spans:
            if (_extends_number(anchor.quote[0], anchor.prefix[-2:][::-1], text[max(0, start-2):start][::-1])
                    or _extends_number(anchor.quote[-1], anchor.suffix[:2], text[end:end+2])):
                continue
            scores = []
            if prefix:
                left = bisect_right(ends, start)
                before = normalized[max(0, left-len(prefix)-1):left].rstrip()[-len(prefix):]
                scores.append(_side_score(prefix, before, prefix=True))
            if suffix:
                right = bisect_left(starts, end)
                after = normalized[right:right+len(suffix)+1].lstrip()[:len(suffix)]
                scores.append(_side_score(suffix, after))
            compatible = sum(score >= CORRECTION_CONTEXT_THRESHOLD for score in scores)
            if compatible or not scores:
                candidates.append(((compatible, sum(scores)), unit_id, Located(start, end, True)))
    if not candidates:
        return None
    score, unit_id, located = max(candidates, key=lambda match: match[0])
    if sum(match[0] == score for match in candidates) != 1:
        return None
    return unit_id, located


def _best(anchor: Anchor, text: str, spans, exact: bool):
    spans = list(spans)
    if not spans:
        return None
    start, end = max(spans, key=lambda span: (
        _context(anchor, text, *span), -abs(span[0]-anchor.start), -span[0]))
    return Located(start, end, exact)


def locate(anchor: Anchor, text: str) -> Located | None:
    if not anchor.quote:
        return None
    found = _best(anchor, text, _occurrences(text, anchor.quote), True)
    if found:
        return found
    found = _best(anchor, text, _spaced(text, anchor.quote), False)
    if found:
        return found

    # La finestra è delimitata dal contesto, anche se il passaggio si è spostato.
    # Senza almeno un contesto ritrovato non si indovina una sostituzione.
    prefixes = list(_occurrences(text, anchor.prefix)) if anchor.prefix else []
    suffixes = list(_occurrences(text, anchor.suffix)) if anchor.suffix else []
    candidates = set()
    size = len(anchor.quote)
    if not anchor.prefix and not anchor.suffix and text:
        candidates.add((0, len(text)))
    for _, start in prefixes:
        for end, _ in suffixes:
            if start < end and size * 0.5 <= end-start <= size * 1.5:
                candidates.add((start, end))
        if not anchor.suffix and size * 0.5 <= len(text)-start <= size * 1.5:
            candidates.add((start, len(text)))
    if not anchor.prefix:
        for end, _ in suffixes:
            if size * 0.5 <= end <= size * 1.5:
                candidates.add((0, end))
    candidates = [span for span in candidates
                  if _similar(anchor.quote, text[span[0]:span[1]]) >= FUZZY_THRESHOLD]
    return _best(anchor, text, candidates, False)
