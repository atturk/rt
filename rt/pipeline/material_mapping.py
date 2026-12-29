"""
rt.pipeline.material_mapping
Assegnazione delle pagine dei materiali alle sottounità didattiche (MF1).
- MF1a: Ricerca locale delle candidate con TF-IDF, rimozione stopwords italiane
  (inclusi intercalari del parlato) e stemmer italiano puro Python.
- MF1b: Valutazione sì/no tramite Jev Decision API con aggregazione a macro-unità (>= 3).
- MF1c-MF1e: Integrazione nella pipeline prima della rielaborazione.
"""
from rt.core.archive import file_type, page_image_path
from rt.core.captions import page_alt

import json
import math
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple

from rt.llm.cancel import RunCancelled
from rt.llm.errors import SpendLimitReached
from rt.core.lesson_paths import lesson_path
from rt.core.models import Outline, Segment, SegmentsData
from rt.storage import fs

DIDACTIC_THRESHOLD = 0.85
OFF_TOPIC_THRESHOLD = 0.2
DUPLICATE_JACCARD_THRESHOLD = 0.8

# Intercalari del parlato e stopwords italiane
ITALIAN_STOPWORDS: Set[str] = {
    # Articoli
    "il", "lo", "la", "i", "gli", "le", "un", "uno", "una", "l",
    # Preposizioni semplici e articolate
    "di", "a", "da", "in", "con", "su", "per", "tra", "fra",
    "del", "dello", "della", "dei", "degli", "delle",
    "al", "allo", "alla", "ai", "agli", "alle",
    "dal", "dallo", "dalla", "dai", "dagli", "dalle",
    "nel", "nello", "nella", "nei", "negli", "nelle",
    "sul", "sullo", "sulla", "sui", "sugli", "sulle",
    # Pronomi e particelle
    "che", "chi", "cui", "quale", "quali", "questo", "questa", "questi", "queste",
    "quello", "quella", "quelli", "quelle", "ciò", "mi", "ti", "si", "ci", "vi", "ne",
    "li", "me", "te", "se", "noi", "voi", "loro", "esso", "essa", "essi", "esse",
    "mio", "tuo", "suo", "nostro", "vostro", "mia", "tua", "sua", "nostra", "vostra",
    "miei", "tuoi", "suoi", "nostri", "vostri", "mie", "tue", "sue", "nostre", "vostre",
    # Congiunzioni
    "e", "ed", "o", "oppure", "ma", "però", "tuttavia", "né", "se", "come", "quando",
    "dove", "affinché", "poiché", "perché", "perchè", "mentre", "invece",
    # Avverbi e forme comuni
    "non", "più", "anche", "solo", "quasi", "già", "ancora", "molto", "poco", "assai",
    "troppo", "tanto", "quanto", "sì", "no", "forse", "mai", "sempre", "subito", "poi",
    "ora", "adesso", "qui", "qua", "lì", "là",
    # Ausiliari e verbi frequenti
    "è", "sono", "era", "erano", "stato", "stati", "stata", "state", "essere", "fu",
    "ha", "hanno", "aveva", "avevano", "avuto", "avere", "ho", "abbiamo", "avete",
    "siamo", "siete", "sei", "ero", "sta", "stanno", "stava", "stavano", "stiamo",
    "fare", "fa", "fanno", "faceva", "fatto", "va", "vanno", "andare",
    # Intercalari del parlato (come richiesto esplicitamente nel piano MF1a)
    "quindi", "diciamo", "cioè", "allora", "praticamente", "insomma", "ecco",
    "comunque", "veramente", "appunto", "magari", "proprio", "vediamo", "esatto",
    "tipo", "bene", "niente", "chiaramente", "ovviamente", "sostanzialmente",
}

WORD_PATTERN = re.compile(r"[a-zA-ZàèéìòùÀÈÉÌÒÙ]{2,}")


def stem_italian(word: str) -> str:
    """Stemmer italiano rule-based leggero e deterministico, senza dipendenze esterne."""
    w = word.lower().strip()
    if len(w) <= 3:
        return w
    # Normalizzazione accenti finali
    w = (w.replace("à", "a")
          .replace("è", "e")
          .replace("é", "e")
          .replace("ì", "i")
          .replace("ò", "o")
          .replace("ù", "u"))

    # 1. Suffissi derivazionali lunghi
    long_suffixes = (
        "ativamente", "abilmente", "ibilmente", "ivamente", "osamente", "amente", "mente",
        "icazione", "icazioni", "izzazione", "izzazioni", "azione", "azioni",
        "amento", "amenti", "imento", "imenti",
        "abilita", "ibilita", "attivita",
        "abile", "abili", "ibile", "ibili",
        "istico", "istica", "istici", "istiche",
        "atore", "atori", "atrice", "atrici",
        "issimo", "issima", "issimi", "issime",
    )
    for sfx in long_suffixes:
        if w.endswith(sfx) and len(w) - len(sfx) >= 3:
            w = w[:-len(sfx)]
            break

    # 2. Suffissi verbali
    verb_suffixes = (
        "assero", "assimo", "eranno", "erebbero", "eremmo", "ereste", "eresti",
        "essero", "essimo", "iranno", "irebbero", "iremmo", "ireste", "iresti",
        "avamo", "avate", "evamo", "evate", "ivamo", "ivate",
        "arono", "erono", "irono", "eremo", "iremo",
        "ando", "endo",
        "asse", "assi", "esse", "essi", "isse", "issi",
        "ammo", "emmo", "immo",
        "iamo", "iate",
        "asse", "asti", "este", "esti", "iste", "isti",
        "avano", "evano", "ivano",
        "ava", "avi", "avo", "eva", "evi", "evo", "iva", "ivi", "ivo",
        "are", "ere", "ire", "ato", "ata", "ati", "ate", "uto", "uta", "uti", "ute", "ito", "ita", "iti", "ite",
        "ano", "eno", "ono",
    )
    for sfx in verb_suffixes:
        if w.endswith(sfx) and len(w) - len(sfx) >= 3:
            w = w[:-len(sfx)]
            break

    # 3. Suffissi nominali semplici
    nominal_suffixes = (
        "ismo", "ismi", "ista", "isti", "iste",
        "ita", "ico", "ica", "ici", "iche", "oso", "osa", "osi", "ose"
    )
    for sfx in nominal_suffixes:
        if w.endswith(sfx) and len(w) - len(sfx) >= 3:
            w = w[:-len(sfx)]
            break

    # 4. Riduzione vocale tematica finale
    if len(w) > 3 and w[-1] in ("o", "a", "e", "i", "u"):
        w = w[:-1]

    return w


def tokenize_text(text: str) -> List[str]:
    """Estrae token radicalizzati escludendo stopwords e intercalari."""
    words = WORD_PATTERN.findall(text.lower())
    tokens: List[str] = []
    for w in words:
        if w in ITALIAN_STOPWORDS or len(w) < 2:
            continue
        stem = stem_italian(w)
        if stem and stem not in ITALIAN_STOPWORDS:
            tokens.append(stem)
    return tokens


@dataclass
class SubunitCorpusEntry:
    unit_id: str
    macro_id: str
    title: str
    transcript: str
    tokens: List[str]
    tf_vector: Dict[str, float]


@dataclass
class CandidateSubunit:
    unit_id: str
    macro_id: str
    title: str
    transcript: str
    score: float


def build_subunit_corpus(outline: Outline, segments_data: SegmentsData) -> Tuple[List[SubunitCorpusEntry], Dict[str, float]]:
    """Costruisce il corpus delle sottounità con i rispettivi vettori TF-IDF normalizzati."""
    seg_by_id = {s.id: s for s in segments_data.segments}
    all_segs = segments_data.segments
    entries: List[SubunitCorpusEntry] = []

    for macro in outline.macro_sections:
        for unit in macro.units:
            start_seg = seg_by_id.get(unit.start_segment_id)
            end_seg = seg_by_id.get(unit.end_segment_id)
            if start_seg and end_seg and start_seg.index <= end_seg.index:
                unit_segs = all_segs[start_seg.index - 1 : end_seg.index]
                transcript = " ".join(s.text_raw for s in unit_segs)
            else:
                transcript = ""
            full_text = f"{unit.title} {transcript}"
            tokens = tokenize_text(full_text)
            entries.append(SubunitCorpusEntry(
                unit_id=unit.id,
                macro_id=str(macro.id),
                title=unit.title,
                transcript=transcript,
                tokens=tokens,
                tf_vector={},
            ))

    num_units = len(entries)
    if num_units == 0:
        return [], {}

    # Calcolo Document Frequency (DF)
    df: Dict[str, int] = {}
    for entry in entries:
        seen = set(entry.tokens)
        for term in seen:
            df[term] = df.get(term, 0) + 1

    # Calcolo IDF: ln((N + 1) / (df + 1)) + 1.0 (termini rari pesano di più)
    idf: Dict[str, float] = {
        term: math.log((num_units + 1.0) / (freq + 1.0)) + 1.0
        for term, freq in df.items()
    }

    # Calcolo vettori normalizzati per ogni sottounità
    for entry in entries:
        term_counts: Dict[str, int] = {}
        for t in entry.tokens:
            term_counts[t] = term_counts.get(t, 0) + 1

        vec: Dict[str, float] = {
            t: count * idf[t] for t, count in term_counts.items()
        }
        norm = math.sqrt(sum(v * v for v in vec.values()))
        if norm > 0:
            entry.tf_vector = {t: v / norm for t, v in vec.items()}
        else:
            entry.tf_vector = {}

    return entries, idf


def find_candidate_subunits_for_page(
    page_text: str,
    corpus: List[SubunitCorpusEntry],
    idf: Dict[str, float],
) -> List[CandidateSubunit]:
    """
    Individua fino a 5 sottounità candidate per una pagina di materiale non principale (MF1a).
    Si tengono le candidate con punteggio almeno metà del migliore, al massimo 5.
    Se la pagina non ha testo utile o non ci sono candidate, restituisce una lista vuota.
    """
    page_tokens = tokenize_text(page_text)
    # Pagina senza testo utile (meno di 3 token utili o priva di testo)
    if len(page_tokens) < 3 or not corpus:
        return []

    # Calcolo vettore TF-IDF della pagina
    page_counts: Dict[str, int] = {}
    for t in page_tokens:
        page_counts[t] = page_counts.get(t, 0) + 1

    page_vec: Dict[str, float] = {}
    for t, count in page_counts.items():
        if t in idf:
            page_vec[t] = count * idf[t]

    page_norm = math.sqrt(sum(v * v for v in page_vec.values()))
    if page_norm == 0:
        return []

    normalized_page_vec = {t: v / page_norm for t, v in page_vec.items()}

    # Calcolo somiglianza coseno con ogni sottounità
    scored: List[Tuple[float, SubunitCorpusEntry]] = []
    for entry in corpus:
        if not entry.tf_vector:
            continue
        sim = sum(normalized_page_vec[t] * entry.tf_vector[t]
                  for t in normalized_page_vec if t in entry.tf_vector)
        if sim > 0:
            scored.append((sim, entry))

    if not scored:
        return []

    # Ordina per somiglianza decrescente
    scored.sort(key=lambda x: x[0], reverse=True)
    best_score = scored[0][0]
    if best_score <= 0:
        return []

    threshold = 0.5 * best_score
    candidates: List[CandidateSubunit] = []
    for sim, entry in scored:
        if sim >= threshold and len(candidates) < 5:
            candidates.append(CandidateSubunit(
                unit_id=entry.unit_id,
                macro_id=entry.macro_id,
                title=entry.title,
                transcript=entry.transcript,
                score=sim,
            ))

    return candidates


STATE_FILE = "material_attachments.json"
CACHE_FILE = "material_decisions.json"


def _read_json(lesson_dir: str, name: str) -> Dict[str, Any]:
    path = lesson_path(lesson_dir, name)
    if not fs.isfile(path):
        return {}
    try:
        with fs.open(path, encoding="utf-8") as stream:
            return json.load(stream)
    except Exception:
        return {}


def _write_json(lesson_dir: str, name: str, data: Dict[str, Any]) -> None:
    path = lesson_path(lesson_dir, name)
    tmp_path = path + ".tmp"
    with fs.open(tmp_path, "w", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)


def transcript_windows(page_text, transcript, idf=None):
    """Due passaggi non sovrapposti, ordinati come nel parlato e vicini a 600 caratteri."""
    sentences = []
    for sentence in re.split(r'(?<=[.!?])\s+|\n+', transcript.strip()):
        # Parlato senza punteggiatura: una "frase" può essere un'unità intera; si spezza a parole.
        while len(sentence) > 600:
            cut = sentence.rfind(' ', 0, 600)
            cut = cut if cut > 0 else 600
            sentences.append(sentence[:cut])
            sentence = sentence[cut:].strip()
        if sentence:
            sentences.append(sentence)
    windows = []
    current = ''
    for sentence in sentences:
        if current and len(current) + len(sentence) + 1 > 600:
            windows.append(current)
            current = ''
        current = (current + ' ' + sentence).strip()
    if current:
        windows.append(current)
    if len(windows) <= 2:
        return windows
    if idf is None:
        counts = {}
        for window in windows:
            for token in set(tokenize_text(window)):
                counts[token] = counts.get(token, 0) + 1
        idf = {token: math.log((len(windows) + 1) / (count + 1)) + 1
               for token, count in counts.items()}

    def vector(text):
        result = {}
        for token in tokenize_text(text):
            result[token] = result.get(token, 0) + idf.get(token, 0)
        norm = math.sqrt(sum(v * v for v in result.values()))
        return {token: weight / norm for token, weight in result.items()} if norm else {}

    page_vector = vector(page_text)
    scores = [(sum(value * page_vector.get(token, 0) for token, value in vector(text).items()), i)
              for i, text in enumerate(windows)]
    best = sorted(scores, key=lambda item: (-item[0], item[1]))[:2]
    return [windows[i] for _, i in sorted(best, key=lambda item: item[1])]


def _source_label(source: Any) -> str:
    """Restituisce il nome file leggibile della fonte per i log."""
    file_attr = getattr(source, "file", None)
    if file_attr:
        return os.path.basename(file_attr)
    return str(getattr(source, "id", "") or "?")


def _outcome_label(
    assigned_units: List[str],
    assigned_macros: List[str],
    page: Dict[str, Any],
) -> str:
    """Etichetta sintetica dell'esito della classificazione per api.log."""
    if page.get("off_topic"):
        return "fuori tema"
    if page.get("unplaced"):
        return "non collocata"
    if assigned_units:
        return f"sottounità {assigned_units[0]}"
    if assigned_macros:
        return f"macro {assigned_macros[0]}"
    return "introduttiva"


def _log_page_classification(
    source: Any,
    page: Dict[str, Any],
    candidates: List[CandidateSubunit],
    probabilities: Dict[str, float],
    outcome: str,
) -> None:
    """Scrive una riga di log per pagina in api.log."""
    file_label = _source_label(source)
    page_num = page.get("numero", "?")
    cand_ids = [c.unit_id for c in candidates]
    probs_rounded = {k: round(float(v), 3) for k, v in probabilities.items()}
    print(
        f"📎 Materiale {file_label} p.{page_num}: candidate {cand_ids} "
        f"probabilità {probs_rounded} → {outcome}",
        flush=True,
    )


def classify_material_page(
    page: Dict[str, Any],
    candidates: List[CandidateSubunit],
    source: Any,
    lesson_dir: str,
    cached: Dict[str, Any],
    *,
    mock: bool = False,
    ctx: Any = None,
    idf: Optional[Dict[str, float]] = None,
    cache_lock: Any = None,
    classifier_available: Optional[bool] = None,
) -> Tuple[List[str], List[str]]:
    """
    Classifica una pagina rispetto alle sottounità candidate usando Jev (MF1b).
    Restituisce (assigned_unit_ids, assigned_macro_ids).
    Se passa per 3 o più sottounità della stessa macro, va sotto la macro al posto loro.
    Se il classificatore è spento o in errore: restituisce ([], []).
    """
    if not candidates and not page.get("testo", "").strip() and not page.get("immagini"):
        page["unplaced"] = False
        page["off_topic"] = False
        page["_didactic_ok"] = False
        page["_best_prob"] = 0.0
        _log_page_classification(source, page, candidates, {}, "introduttiva")
        return [], []

    from rt.core.config import load_config, classifier_job
    from rt.services.enrichment_service import digest, decision
    from rt.llm.jev_client import JevNoulQuestion, JevNoulAnswer, classifier_job_available
    from rt.llm.client import LLMClient

    cfg = classifier_job(load_config(), "images")
    if cfg.mode == "off":
        page["unplaced"] = False
        page["off_topic"] = False
        page["_didactic_ok"] = False
        page["_best_prob"] = 0.0
        _log_page_classification(source, page, candidates, {}, "classificatore spento")
        return [], []

    threshold = cfg.threshold if getattr(cfg, "threshold", None) is not None else 0.7
    force_mock = LLMClient(force_mock=mock).force_mock
    if not force_mock and classifier_available is False:
        page["unplaced"] = False
        page["off_topic"] = False
        page["_didactic_ok"] = False
        page["_best_prob"] = 0.0
        return [], []

    # Domande noul, una per candidata
    questions: Dict[str, JevNoulQuestion] = {}
    for c in candidates:
        q_key = f"unit_{c.unit_id.replace('.', '_')}"
        questions[q_key] = JevNoulQuestion(
            instructions=f"La pagina spiega o illustra un argomento trattato in modo specifico nella sottounità «{c.title}», non solo la stessa materia."
        )
    questions['didactic_content'] = JevNoulQuestion(instructions=(
        "La pagina contiene contenuto didattico vero, da studiare, e non soltanto una copertina, "
        "un titolo di sezione, un indice, una scaletta, ringraziamenti, vignette o immagini decorative?"))

    # Due finestre pertinenti per candidata, mai la lezione intera.
    candidates_text = "\n\n".join(
        f"### Sottounità {c.unit_id}: {c.title}\n"
        + "\n[…]\n".join(transcript_windows(page['testo'], c.transcript, idf))
        for c in candidates
    ) if candidates else "(nessuna)"
    prompt_state = (
        f"PAGINA DEL MATERIALE (pagina {page['numero']})\n"
        f"{page['testo']}\n\n"
        f"SOTTOUNITÀ CANDIDATE\n"
        f"{candidates_text}"
    )

    pid = f"{source.id}:{page['numero']}"
    key = digest([
        source.impronta,
        page["numero"],
        page["testo"],
        [c.unit_id for c in candidates],
        {k: q.model_dump() for k, q in questions.items()},
        cfg.model,
        candidates_text,
    ])

    from contextlib import nullcontext
    lock = cache_lock if cache_lock is not None else nullcontext()

    probabilities: Dict[str, float] = {}
    with lock:
        entry = dict(cached.get(pid, {}))
    if entry.get("key") == key and "probabilities" in entry:
        probabilities = entry["probabilities"]
    elif force_mock:
        # Mock deterministico: prima candidata 0.9, le altre 0.1
        for idx, c in enumerate(candidates):
            q_key = f"unit_{c.unit_id.replace('.', '_')}"
            probabilities[q_key] = 0.9 if idx == 0 else 0.1
        probabilities['didactic_content'] = 0.9
        with lock:
            cached[pid] = {"key": key, "probabilities": probabilities}
            _write_json(lesson_dir, CACHE_FILE, cached)
    elif classifier_available is None and not classifier_job_available(cfg)[0]:
        page["unplaced"] = False
        page["off_topic"] = False
        page["_didactic_ok"] = False
        page["_best_prob"] = 0.0
        return [], []
    else:
        try:
            if ctx:
                ctx.check_cancelled()
            resp = decision(
                prompt_state,
                questions,
                lesson_dir=lesson_dir,
                job_name="image_unit_judge",
                unit_id=pid,
            )
            for k in questions:
                ans = resp.answers.get(k)
                if isinstance(ans, JevNoulAnswer):
                    probabilities[k] = ans.noul
                else:
                    probabilities[k] = 0.0
            with lock:
                cached[pid] = {"key": key, "probabilities": probabilities}
                _write_json(lesson_dir, CACHE_FILE, cached)
        except (RunCancelled, SpendLimitReached):
            raise
        except Exception:
            # Il classificatore spento o in errore: nessuna pagina assegnata, la lezione si fa lo stesso
            page["unplaced"] = False
            page["off_topic"] = False
            page["_didactic_ok"] = False
            page["_best_prob"] = 0.0
            _log_page_classification(source, page, candidates, {}, "errore classificatore")
            return [], []

    if probabilities.get('didactic_content', 0.0) < DIDACTIC_THRESHOLD:
        page["unplaced"] = False
        page["off_topic"] = False
        page["_didactic_ok"] = False
        page["_best_prob"] = 0.0
        _log_page_classification(source, page, candidates, probabilities, "introduttiva")
        return [], []

    if not candidates:
        page["unplaced"] = True
        page["off_topic"] = False
        page["_didactic_ok"] = True
        page["_best_prob"] = 0.0
        _log_page_classification(source, page, candidates, probabilities, "non collocata")
        return [], []

    best_candidate = max(
        candidates,
        key=lambda c: probabilities.get(f"unit_{c.unit_id.replace('.', '_')}", 0.0),
    )
    best_prob = probabilities.get(f"unit_{best_candidate.unit_id.replace('.', '_')}", 0.0)
    page["_didactic_ok"] = True
    page["_best_prob"] = best_prob
    page["_best_unit"] = best_candidate.unit_id

    if best_prob < OFF_TOPIC_THRESHOLD:
        page["unplaced"] = False
        page["off_topic"] = True
        _log_page_classification(source, page, candidates, probabilities, "fuori tema")
        return [], []

    # Sottounità approvate con probabilità >= soglia
    approved_candidates: List[CandidateSubunit] = []
    for c in candidates:
        q_key = f"unit_{c.unit_id.replace('.', '_')}"
        prob = probabilities.get(q_key, 0.0)
        if prob >= threshold:
            approved_candidates.append(c)

    # Raggruppamento per macro-unità: se >= 3 sottounità della stessa macro, va sotto la macro
    by_macro: Dict[str, List[CandidateSubunit]] = {}
    for c in approved_candidates:
        by_macro.setdefault(c.macro_id, []).append(c)

    if not approved_candidates:
        page["unplaced"] = True
        page["off_topic"] = False
        _log_page_classification(source, page, candidates, probabilities, "non collocata")
        return [], [best_candidate.macro_id]

    page["unplaced"] = False
    page["off_topic"] = False
    best = max(approved_candidates, key=lambda c: probabilities[f"unit_{c.unit_id.replace('.', '_')}"])
    if len(by_macro[best.macro_id]) >= 3:
        _log_page_classification(source, page, candidates, probabilities, f"macro {best.macro_id}")
        return [], [best.macro_id]
    _log_page_classification(source, page, candidates, probabilities, f"sottounità {best.unit_id}")
    return [best.unit_id], []


@dataclass(frozen=True)
class PageSourceIdentity:
    """Identità minima della fonte per la cache, anche per file caricati senza registro fonti."""
    id: str
    impronta: str


def place_page_in_outline(page, corpus, idf, source, lesson_dir, cached, *, mock=False, ctx=None,
                          mock_fallback=False, cache_lock=None, classifier_available=None):
    """Candidate TF-IDF e stessa decisione per import materiali e Arricchimento.

    Il fallback serve soltanto a conservare i fixture storici dell'import in mock.
    I caricamenti senza candidate restano non collocati, anche in mock.
    """
    if ctx:
        ctx.check_cancelled()
    if page.get("mapping_skip"):
        return [], []
    page_dict = {**page, "testo": page.get("mapping_text", page.get("testo", ""))}
    candidates = find_candidate_subunits_for_page(page_dict.get("testo", ""), corpus, idf)
    if not candidates and mock and mock_fallback and corpus and page_dict.get("testo", "").strip():
        entry = corpus[0]
        candidates = [CandidateSubunit(entry.unit_id, entry.macro_id, entry.title, entry.transcript, 1.0)]
    res = classify_material_page(page_dict, candidates, source, lesson_dir, cached, mock=mock, ctx=ctx, idf=idf, cache_lock=cache_lock, classifier_available=classifier_available)
    for flag in ("unplaced", "off_topic", "_didactic_ok", "_best_prob", "_best_unit"):
        if flag in page_dict:
            page[flag] = page_dict[flag]
    return res


def append_page_placements(units, macros, image_hash, assigned_units, assigned_macros):
    """Aggiunge senza cancellare né duplicare le immagini già collocate."""
    for target, ids in ((units, assigned_units), (macros, assigned_macros)):
        for section_id in ids:
            hashes = target.setdefault(section_id, [])
            if image_hash not in hashes:
                hashes.append(image_hash)


def _page_title_and_tokens(text: str) -> Tuple[str, Set[str]]:
    """Estrae il titolo normalizzato (prima riga non vuota) e i token del testo."""
    title = ""
    for line in (text or "").splitlines():
        cleaned = " ".join(line.lower().split())
        if cleaned:
            title = cleaned
            break
    tokens = set(tokenize_text(text or ""))
    if not tokens:
        tokens = set(re.findall(r"[0-9a-zA-ZàèéìòùÀÈÉÌÒÙ]+", (text or "").lower()))
    return title, tokens


def _are_duplicate_pages(
    title_a: str,
    tokens_a: Set[str],
    title_b: str,
    tokens_b: Set[str],
) -> bool:
    """Due pagine sono doppie se hanno lo stesso titolo (prima riga) e Jaccard dei token >= 0,8."""
    if not title_a or title_a != title_b or not tokens_a or not tokens_b:
        return False
    union = tokens_a | tokens_b
    return bool(union) and (len(tokens_a & tokens_b) / len(union)) >= DUPLICATE_JACCARD_THRESHOLD


def resolve_duplicate_pages(records: List[Dict[str, Any]]) -> None:
    """Allinea le pagine doppie alla collocazione della copia con la probabilità più alta."""
    by_title: Dict[str, List[int]] = {}
    tokens_by_idx: Dict[int, Set[str]] = {}
    title_by_idx: Dict[int, str] = {}

    for idx, rec in enumerate(records):
        page = rec["page"]
        if rec.get("used_image_decision") or page.get("mapping_skip"):
            continue
        text = page.get("mapping_text", page.get("testo", ""))
        title, tokens = _page_title_and_tokens(text)
        if not title or not tokens:
            continue
        title_by_idx[idx] = title
        tokens_by_idx[idx] = tokens
        by_title.setdefault(title, []).append(idx)

    for indices in by_title.values():
        if len(indices) < 2:
            continue
        visited: Set[int] = set()
        for start in indices:
            if start in visited:
                continue
            component: List[int] = []
            stack = [start]
            visited.add(start)
            while stack:
                cur = stack.pop()
                component.append(cur)
                for nxt in indices:
                    if nxt in visited:
                        continue
                    if _are_duplicate_pages(
                        title_by_idx[cur], tokens_by_idx[cur],
                        title_by_idx[nxt], tokens_by_idx[nxt],
                    ):
                        visited.add(nxt)
                        stack.append(nxt)
            if len(component) < 2:
                continue
            component.sort()
            winner_idx = max(
                component,
                key=lambda i: (
                    bool(records[i]["page"].get("_didactic_ok")),
                    float(records[i]["page"].get("_best_prob", 0.0)),
                ),
            )
            winner = records[winner_idx]
            winner_outcome = _outcome_label(
                winner["assigned_units"],
                winner["assigned_macros"],
                winner["page"],
            )
            for i in component:
                if i == winner_idx:
                    continue
                rec = records[i]
                changed = (
                    rec["assigned_units"] != winner["assigned_units"]
                    or rec["assigned_macros"] != winner["assigned_macros"]
                    or bool(rec["page"].get("unplaced")) != bool(winner["page"].get("unplaced"))
                    or bool(rec["page"].get("off_topic")) != bool(winner["page"].get("off_topic"))
                )
                rec["assigned_units"] = list(winner["assigned_units"])
                rec["assigned_macros"] = list(winner["assigned_macros"])
                rec["page"]["unplaced"] = bool(winner["page"].get("unplaced"))
                rec["page"]["off_topic"] = bool(winner["page"].get("off_topic"))
                if changed:
                    src_label = _source_label(rec["source"])
                    print(
                        f"📎 Materiale {src_label} p.{rec['page'].get('numero', '?')}: "
                        f"doppia di p.{winner['page'].get('numero', '?')} → {winner_outcome}",
                        flush=True,
                    )


_NAME_DT_DASHED = re.compile(
    r"(?:^|[^0-9])(\d{4})-(\d{2})-(\d{2})[_ T](\d{2})[-:](\d{2})[-:](\d{2})(?:$|[^0-9])"
)
_NAME_DT_WHATSAPP = re.compile(
    r"(?:^|[^0-9])(\d{4})-(\d{2})-(\d{2})\s+at\s+(\d{2})\.(\d{2})\.(\d{2})(?:$|[^0-9])",
    re.IGNORECASE,
)
_NAME_DT_COMPACT = re.compile(
    r"(?:^|[^0-9])(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:\d{3})?(?:$|[^0-9])"
)
_WHATSAPP_COPY_RE = re.compile(r"\((\d+)\)$")


def _whatsapp_copy_index(filename: str) -> int:
    """Indice «(n)» nei nomi WhatsApp (0 se assente)."""
    stem = os.path.splitext(os.path.basename(filename or ""))[0].strip()
    m = _WHATSAPP_COPY_RE.search(stem)
    return int(m.group(1)) if m else 0


def _parse_datetime_from_name(filename: str) -> Optional[datetime]:
    """Estrae data e ora da nomi tipo photo_YYYY-MM-DD_HH-MM-SS, WhatsApp YYYY-MM-DD at HH.MM.SS, IMG_YYYYMMDD_HHMMSS."""
    base = os.path.basename(filename or "")
    for pat in (_NAME_DT_DASHED, _NAME_DT_WHATSAPP, _NAME_DT_COMPACT):
        m = pat.search(base)
        if not m:
            continue
        try:
            year, month, day, hour, minute, second = (int(g) for g in m.groups())
            return datetime(year, month, day, hour, minute, second)
        except ValueError:
            return None
    return None


def resolve_uncertain_pages_by_sequence(
    records: List[Dict[str, Any]],
    outline: Outline,
    lesson_dir: str,
) -> None:
    """Secondo passaggio sulle pagine `unplaced` con _best_prob >= 0.5 usando i vicini nella sequenza."""
    if not records:
        return
    unit_order: Dict[str, int] = {}
    idx = 0
    for macro in outline.macro_sections:
        for unit in macro.units:
            unit_order[unit.id] = idx
            idx += 1
    if not unit_order:
        return

    photo_records: List[Dict[str, Any]] = []
    by_source: Dict[str, List[Dict[str, Any]]] = {}
    for rec in records:
        src = rec["source"]
        if file_type(getattr(src, "file", "") or "") == "immagine":
            photo_records.append(rec)
        else:
            sid = str(getattr(src, "id", "") or id(src))
            by_source.setdefault(sid, []).append(rec)

    dt_cache: Dict[str, Optional[datetime]] = {}

    def _photo_sort_key(rec: Dict[str, Any]) -> Tuple[int, datetime, int, str, int]:
        src = rec["source"]
        sid = str(getattr(src, "id", "") or id(src))
        if sid not in dt_cache:
            dt_cache[sid] = _photo_shot_datetime(lesson_dir, src)
        dt = dt_cache[sid]
        fname = os.path.basename(getattr(src, "file", "") or "")
        return (
            0 if dt is not None else 1,
            dt if dt is not None else datetime.min,
            _whatsapp_copy_index(fname),
            fname,
            int(rec["page"].get("numero") or 0),
        )

    sequences: List[List[Dict[str, Any]]] = []
    if photo_records:
        sequences.append(sorted(photo_records, key=_photo_sort_key))
    for recs in by_source.values():
        sequences.append(sorted(recs, key=lambda r: int(r["page"].get("numero") or 0)))

    def _placed_unit(rec: Dict[str, Any]) -> Optional[str]:
        page = rec["page"]
        if page.get("unplaced") or page.get("off_topic"):
            return None
        units = rec.get("assigned_units") or []
        return units[0] if units else None

    for seq in sequences:
        initial_units = [_placed_unit(r) for r in seq]
        for i, rec in enumerate(seq):
            page = rec["page"]
            if not page.get("unplaced"):
                continue
            best_prob = float(page.get("_best_prob") or 0.0)
            best_unit = page.get("_best_unit")
            if best_prob < 0.5 or not best_unit or best_unit not in unit_order:
                continue

            prev_unit: Optional[str] = None
            for j in range(i - 1, -1, -1):
                if initial_units[j] is not None:
                    prev_unit = initial_units[j]
                    break

            next_unit: Optional[str] = None
            for j in range(i + 1, len(seq)):
                if initial_units[j] is not None:
                    next_unit = initial_units[j]
                    break

            matches_neighbor = (prev_unit is not None and best_unit == prev_unit) or (
                next_unit is not None and best_unit == next_unit
            )
            in_between = False
            if prev_unit in unit_order and next_unit in unit_order:
                in_between = unit_order[prev_unit] <= unit_order[best_unit] <= unit_order[next_unit]
            if not (matches_neighbor or in_between):
                continue

            page["unplaced"] = False
            page["off_topic"] = False
            rec["assigned_units"] = [best_unit]
            rec["assigned_macros"] = []
            src_label = _source_label(rec["source"])
            page_num = page.get("numero", "?")
            print(
                f"📎 Materiale {src_label} p.{page_num}: "
                f"in dubbio ({round(best_prob, 3)}) → sottounità {best_unit} (per sequenza)",
                flush=True,
            )


def _read_exif_datetime_original(path: str) -> Optional[datetime]:
    """Legge EXIF DateTimeOriginal (tag 36867) da un'immagine locale/DB."""
    if not path or not fs.isfile(path):
        return None
    try:
        from PIL import Image
        try:
            from pillow_heif import register_heif_opener
            register_heif_opener()
        except ImportError:
            pass
        with fs.open(path, "rb") as stream:
            data = stream.read()
        with Image.open(__import__("io").BytesIO(data)) as image:
            exif = image.getexif()
            if not exif:
                return None
            raw = exif.get(36867)
            if not raw and hasattr(exif, "get_ifd"):
                ifd = exif.get_ifd(0x8769)
                if ifd:
                    raw = ifd.get(36867)
            if not raw:
                return None
            text = str(raw).strip().rstrip("\x00")
            return datetime.strptime(text[:19], "%Y:%m:%d %H:%M:%S")
    except Exception:
        return None


def _photo_shot_datetime(lesson_dir: str, source: Any) -> Optional[datetime]:
    """Ora dello scatto: EXIF DateTimeOriginal, altrimenti dal nome del file."""
    path = os.path.join(lesson_dir, source.file) if getattr(source, "file", None) else ""
    dt = _read_exif_datetime_original(path)
    if dt is None and getattr(source, "impronta", None):
        try:
            from rt.core.archive import original_path
            orig = original_path(source.impronta)
            if os.path.isfile(orig):
                dt = _read_exif_datetime_original(orig)
        except Exception:
            pass
    if dt is not None:
        return dt
    return _parse_datetime_from_name(getattr(source, "file", "") or "")


def _audio_creation_time(path: str) -> Optional[datetime]:
    """Tag creation_time dal file audio tramite ffprobe, se disponibile."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not path or not fs.isfile(path):
        return None
    try:
        from rt.core.win_console import win_subprocess_kwargs
        with fs.materialize(path) as real:
            res = subprocess.run(
                [ffprobe, "-v", "error", "-show_entries", "format_tags=creation_time",
                 "-of", "default=noprint_wrappers=1:nokey=1", real],
                capture_output=True, text=True, timeout=15, **win_subprocess_kwargs(),
            )
        if res.returncode != 0:
            return None
        raw = (res.stdout or "").strip()
        if not raw:
            return None
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone().replace(tzinfo=None)
        return dt
    except Exception:
        return None


def _audio_timeline_parts(
    lesson_dir: str,
    all_sources: List[Any],
    segments_data: SegmentsData,
) -> List[Dict[str, Any]]:
    """Parti audio della lezione con inizio reale (se noto), offset cumulativo e durata."""
    from rt.pipeline.source_update import _read_state, _duration
    state = _read_state(lesson_dir)
    cache = state.get("sources", {})
    audio_sources = [s for s in all_sources if getattr(s, "tipo", None) == "audio"]
    parts: List[Dict[str, Any]] = []
    cumulative = 0.0
    for src in audio_sources:
        src_dur = cache.get(src.id, {}).get("duration")
        full_path = os.path.join(lesson_dir, src.file) if getattr(src, "file", None) else ""
        if src_dur is None and full_path and fs.isfile(full_path):
            try:
                src_dur = float(_duration(full_path))
            except Exception:
                src_dur = None
        if src_dur is None and len(audio_sources) == 1:
            src_dur = segments_data.audio_duration_seconds or max(
                (s.end_seconds for s in segments_data.segments), default=0.0
            )
        src_parts = getattr(src, "parti", None) or []
        if len(src_parts) > 1 and all(getattr(p, "durata_s", None) is not None for p in src_parts):
            for p in src_parts:
                p_dur = float(p.durata_s)
                parts.append({
                    "name": p.nome,
                    "start_dt": _parse_datetime_from_name(p.nome),
                    "timeline_offset": cumulative,
                    "duration": p_dur,
                })
                cumulative += p_dur
        else:
            part_name = src_parts[0].nome if src_parts else os.path.basename(src.file or "")
            start_dt = _parse_datetime_from_name(part_name) or _audio_creation_time(full_path)
            parts.append({
                "name": part_name,
                "start_dt": start_dt,
                "timeline_offset": cumulative,
                "duration": src_dur,
            })
            cumulative += float(src_dur or 0.0)
    return parts


def _unit_time_intervals(outline: Outline, segments_data: SegmentsData) -> List[Tuple[str, float, float]]:
    """Intervalli [start_seconds, end_seconds] per ogni unità dell'outline."""
    seg_by_id = {s.id: s for s in segments_data.segments}
    intervals: List[Tuple[str, float, float]] = []
    for macro in outline.macro_sections:
        for unit in macro.units:
            start_seg = seg_by_id.get(unit.start_segment_id)
            end_seg = seg_by_id.get(unit.end_segment_id)
            if start_seg and end_seg:
                intervals.append((unit.id, float(start_seg.start_seconds), float(end_seg.end_seconds)))
    return intervals


def _pick_unit_for_offset(unit_intervals: List[Tuple[str, float, float]], offset: float) -> Optional[str]:
    """Unità i cui segmenti contengono `offset`; se cade tra due unità, quella che inizia prima."""
    if not unit_intervals:
        return None
    for uid, start_s, end_s in unit_intervals:
        if start_s <= offset <= end_s:
            return uid
    preceding = [(start_s, idx, uid) for idx, (uid, start_s, _end_s) in enumerate(unit_intervals) if start_s <= offset]
    if preceding:
        return max(preceding)[2]
    return min((start_s, idx, uid) for idx, (uid, start_s, _end_s) in enumerate(unit_intervals))[2]


def _format_offset_mm_ss(offset_seconds: float) -> str:
    sign = "-" if offset_seconds < 0 else ""
    total = int(round(abs(offset_seconds)))
    minutes, seconds = divmod(total, 60)
    return f"{sign}{minutes:02d}:{seconds:02d}"


def _place_photo_by_time(
    lesson_dir: str,
    source: Any,
    segments_data: SegmentsData,
    audio_parts: List[Dict[str, Any]],
    unit_intervals: List[Tuple[str, float, float]],
) -> Optional[str]:
    """Colloca una foto singola nell'unità corrispondente all'orario dello scatto, se possibile."""
    if not audio_parts or not unit_intervals:
        return None
    photo_dt = _photo_shot_datetime(lesson_dir, source)
    if photo_dt is None:
        return None
    fallback_dur = segments_data.audio_duration_seconds or max(
        (s.end_seconds for s in segments_data.segments), default=0.0
    )
    for part in audio_parts:
        start_dt = part.get("start_dt")
        if start_dt is None:
            continue
        local_offset = (photo_dt - start_dt).total_seconds()
        part_dur = part.get("duration")
        if part_dur is None:
            part_dur = fallback_dur
        if -60.0 <= local_offset <= float(part_dur) + 120.0:
            timeline_offset = float(part["timeline_offset"]) + local_offset
            unit_id = _pick_unit_for_offset(unit_intervals, timeline_offset)
            if unit_id is not None:
                print(
                    f"foto {_source_label(source)} scattata {photo_dt.strftime('%H:%M:%S')} "
                    f"→ offset {_format_offset_mm_ss(timeline_offset)} → unità {unit_id} (per orario)",
                    flush=True,
                )
                return unit_id
    return None


def assign_material_pages(
    lesson_dir: str,
    outline: Outline,
    *,
    mock: bool = False,
    ctx: Any = None,
) -> Dict[str, Any]:
    """
    Assegna le pagine dei materiali alle sottounità e macro sezioni (MF1c-MF1e).
    Eseguita prima della rielaborazione.
    """
    from rt.core.sources import load_sources
    from rt.core.state import read_info_yaml
    from rt.core.materials import material_pages
    from rt.core.source_selection import selection
    from rt.core.segments import load_segments_json
    from rt.pipeline.add_images import (
        compute_image_hash,
        load_image_descriptions,
        save_image_descriptions,
        save_raw_image,
    )
    from rt.pipeline.image_placement import (
        load_image_placement,
        save_image_placement,
    )

    all_sources = load_sources(lesson_dir)
    sources = [s for s in all_sources if s.tipo == "materiale"]
    previous_state = _read_json(lesson_dir, STATE_FILE)
    if not sources and not previous_state:
        return {}

    info = read_info_yaml(lesson_path(lesson_dir, "info.yaml"))
    enabled = str(info.get("allega_materiali", "true")).casefold() not in ("false", "0", "no")

    primary_id = selection(lesson_dir).get("principale")
    segment_path = lesson_path(lesson_dir, "segments.json")
    segments_data = load_segments_json(segment_path) if fs.isfile(segment_path) else SegmentsData()

    audio_parts = _audio_timeline_parts(lesson_dir, all_sources, segments_data)
    unit_intervals = _unit_time_intervals(outline, segments_data)

    corpus, idf = build_subunit_corpus(outline, segments_data)
    cached_decisions = _read_json(lesson_dir, CACHE_FILE)

    units_placement: Dict[str, List[str]] = {}
    macros_placement: Dict[str, List[str]] = {}
    pages_by_unit: Dict[str, List[Dict[str, Any]]] = {}
    pages_by_macro: Dict[str, List[Dict[str, Any]]] = {}
    unplaced_list: List[Dict[str, Any]] = []
    off_topic_list: List[Dict[str, Any]] = []
    classified_records: List[Dict[str, Any]] = []

    descriptions = load_image_descriptions(lesson_dir)

    from rt.core.config import load_config, classifier_job
    from rt.core.materials import image_ext
    from rt.llm.client import LLMClient
    from rt.llm.jev_client import classifier_job_available
    image_cache = None
    from rt.pipeline.image_decision import uses_image_for_material_pages
    read_page_images = uses_image_for_material_pages()
    img_cfg = classifier_job(load_config(), "images")
    if LLMClient(force_mock=mock).force_mock:
        classifier_available = True
    else:
        classifier_available, img_reason = classifier_job_available(img_cfg)
        if not classifier_available and img_cfg.mode != "off":
            import logging
            logging.getLogger(__name__).warning("Classificatore immagini saltato: %s", img_reason)
            print(f"ℹ️ Classificatore immagini saltato ({img_reason}): le pagine non già collocate restano in attesa.", flush=True)
    for source in sources:
        is_primary = (source.id == primary_id)
        pages = material_pages(lesson_dir, source, mock=mock, ctx=ctx)

        if file_type(source.file) == "immagine" and not (is_primary or source.uso == "integra") and pages:
            time_unit_id = _place_photo_by_time(lesson_dir, source, segments_data, audio_parts, unit_intervals)
            if time_unit_id is not None:
                if source.estrai == "solo_immagini":
                    if enabled:
                        for page in pages:
                            for img_rel in page.get("immagini") or []:
                                img_path = page_image_path(source.impronta, img_rel)
                                if not fs.isfile(img_path):
                                    continue
                                with fs.open(img_path, "rb") as stream:
                                    data = stream.read()
                                h = compute_image_hash(data)
                                desc = descriptions.setdefault(h, {
                                    "filename": save_raw_image(lesson_dir, data, h, ext=image_ext(data)),
                                    "source": f"material:{source.id}:{page['numero']}",
                                    "alt_text": page_alt(source.file, page["numero"], page.get("titolo"), single_page=True),
                                })
                                desc.pop("unplaced", None)
                                if (page.get("testo") or "").strip() and not desc.get("ocr_text"):
                                    desc["ocr_text"] = page["testo"]
                                append_page_placements(units_placement, macros_placement, h, [time_unit_id], [])
                else:
                    for page in pages:
                        page["unplaced"] = False
                        page["off_topic"] = False
                        classified_records.append({
                            "source": source,
                            "page": page,
                            "assigned_units": [time_unit_id],
                            "assigned_macros": [],
                            "used_image_decision": True,
                        })
                continue

        if source.estrai == "solo_immagini":
            # Solo immagini: niente testo né contesto; il modello decisionale guarda ogni pagina.
            from rt.pipeline.image_decision import decide_image, load_cache, images_job_on
            if not enabled or not images_job_on() or not classifier_available:
                continue
            image_cache = load_cache(lesson_dir) if image_cache is None else image_cache
            for page in pages:
                for img_rel in page.get("immagini") or []:
                    img_path = page_image_path(source.impronta, img_rel)
                    if not fs.isfile(img_path):
                        continue
                    with fs.open(img_path, "rb") as stream:
                        data = stream.read()
                    h = compute_image_hash(data)
                    try:
                        assigned_units, assigned_macros, role = decide_image(
                            lesson_dir, outline, h, data, "", image_cache, mock=mock, ctx=ctx)
                    except (RunCancelled, SpendLimitReached):
                        raise
                    except Exception:
                        # Come il classificatore sul testo: la lezione si fa lo stesso.
                        continue
                    descriptions.setdefault(h, {
                        "filename": save_raw_image(lesson_dir, data, h, ext=image_ext(data)),
                        "source": f"material:{source.id}:{page['numero']}",
                        "alt_text": page_alt(source.file, page["numero"], page.get("titolo"), single_page=file_type(source.file) == "immagine"),
                    })["ruolo"] = role
                    append_page_placements(units_placement, macros_placement, h, assigned_units, assigned_macros)
            continue

        if is_primary or source.uso == "integra":
            # Le pagine della principale e delle fonti Integra diventano segmenti;
            # le loro immagini vanno alla sottounità i cui segmenti le contengono, senza classificatore.
            seg_by_id = {s.id: s for s in segments_data.segments}
            seg_to_unit: Dict[str, str] = {}
            for macro in outline.macro_sections:
                for u in macro.units:
                    start_seg = seg_by_id.get(u.start_segment_id)
                    end_seg = seg_by_id.get(u.end_segment_id)
                    if start_seg and end_seg:
                        for s in segments_data.segments[start_seg.index - 1 : end_seg.index]:
                            seg_to_unit[s.id] = u.id

            source_segs = [s for s in segments_data.segments if s.source_file == source.id
                           or (is_primary and s.source_file is None and "materiale" in s.flags)]
            # pages è già filtrato da pages_for_use: i numeri originali possono
            # avere buchi, ma l'ordine coincide con quello dei segmenti della fonte.
            for page, segment in zip(pages, source_segs):
                target_unit_id = seg_to_unit.get(segment.id)

                if target_unit_id and enabled and page.get("immagini"):
                    for img_rel in page["immagini"]:
                        img_path = page_image_path(source.impronta, img_rel)
                        if fs.isfile(img_path):
                            with fs.open(img_path, "rb") as stream:
                                data = stream.read()
                            h = compute_image_hash(data)
                            fn = save_raw_image(lesson_dir, data, h, ext=image_ext(data))
                            desc = descriptions.setdefault(h, {
                                "filename": fn,
                                "source": f"material:{source.id}:{page['numero']}",
                                "alt_text": page_alt(source.file, page["numero"], page.get("titolo"), single_page=file_type(source.file) == "immagine"),
                            })
                            page_text = page.get("testo") or page.get("mapping_text") or ""
                            if page_text.strip() and not desc.get("ocr_text"):
                                desc["ocr_text"] = page_text
                            if h not in units_placement.setdefault(target_unit_id, []):
                                units_placement[target_unit_id].append(h)
        else:
            # Materiale non principale: MF1a candidate locali + MF1b classificatore
            if not read_page_images and pages:
                from concurrent.futures import ThreadPoolExecutor, as_completed
                from contextvars import copy_context
                import threading
                from rt.core.config import load_config
                from rt.llm.cancel import raise_if_cancelled

                cache_lock = threading.Lock()
                placed_by_idx: Dict[int, Tuple[List[str], List[str]]] = {}

                def _place_mat_page(p):
                    raise_if_cancelled()
                    return place_page_in_outline(
                        p, corpus, idf, source, lesson_dir, cached_decisions,
                        mock=mock, ctx=ctx, mock_fallback=True, cache_lock=cache_lock,
                        classifier_available=classifier_available,
                    )

                max_workers = max(1, min(load_config().pipeline.parallel_pages, len(pages)))
                with ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="rt-mat-map") as pool:
                    futures = {}
                    try:
                        for idx, page in enumerate(pages):
                            if ctx:
                                ctx.check_cancelled()
                            raise_if_cancelled()
                            futures[pool.submit(copy_context().run, _place_mat_page, page)] = idx
                        for fut in as_completed(futures):
                            if ctx:
                                ctx.check_cancelled()
                            raise_if_cancelled()
                            idx = futures[fut]
                            placed_by_idx[idx] = fut.result()
                    except BaseException:
                        for f in futures:
                            f.cancel()
                        raise
                for idx, page in enumerate(pages):
                    assigned_units, assigned_macros = placed_by_idx[idx]
                    classified_records.append({
                        "source": source,
                        "page": page,
                        "assigned_units": list(assigned_units),
                        "assigned_macros": list(assigned_macros),
                        "used_image_decision": False,
                    })
                continue

            for page in pages:
                if ctx:
                    ctx.check_cancelled()
                placed = None
                used_image_decision = False
                if classifier_available and read_page_images and page.get("has_figures") and page.get("immagini") and not page.get("mapping_skip"):
                    # Il modello decisionale guarda la pagina invece della sola descrizione.
                    from rt.pipeline.image_decision import decide_image, load_cache
                    image_cache = load_cache(lesson_dir) if image_cache is None else image_cache
                    img_path = page_image_path(source.impronta, page["immagini"][0])
                    if fs.isfile(img_path):
                        with fs.open(img_path, "rb") as stream:
                            data = stream.read()
                        h = compute_image_hash(data)
                        try:
                            units_found, macros_found, role = decide_image(
                                lesson_dir, outline, h, data, page["testo"], image_cache, mock=mock, ctx=ctx)
                        except (RunCancelled, SpendLimitReached):
                            raise
                        except Exception:
                            # Il modello non risponde: la pagina si colloca dal testo, come prima.
                            pass
                        else:
                            descriptions.setdefault(h, {
                                "filename": save_raw_image(lesson_dir, data, h, ext=image_ext(data)),
                                "source": f"material:{source.id}:{page['numero']}",
                                "alt_text": page_alt(source.file, page["numero"], page.get("titolo"), single_page=file_type(source.file) == "immagine"),
                            })["ruolo"] = role
                            placed = (units_found, macros_found) if role == "contenuto" else ([], [])
                            used_image_decision = True
                if placed is None:
                    placed = place_page_in_outline(
                        page, corpus, idf, source, lesson_dir, cached_decisions,
                        mock=mock, ctx=ctx, mock_fallback=True,
                        classifier_available=classifier_available,
                    )
                assigned_units, assigned_macros = placed
                classified_records.append({
                    "source": source,
                    "page": page,
                    "assigned_units": list(assigned_units),
                    "assigned_macros": list(assigned_macros),
                    "used_image_decision": used_image_decision,
                })

    resolve_duplicate_pages(classified_records)
    resolve_uncertain_pages_by_sequence(classified_records, outline, lesson_dir)

    for rec in classified_records:
        source = rec["source"]
        page = rec["page"]
        assigned_units = rec["assigned_units"]
        assigned_macros = rec["assigned_macros"]
        page.pop("_didactic_ok", None)
        page.pop("_best_prob", None)
        page.pop("_best_unit", None)

        page_text = page.get("testo") or page.get("mapping_text") or ""
        page_info = {
            "source_id": source.id,
            "source_file": os.path.basename(source.file),
            "page": page["numero"],
            "text": page_text,
        }

        if page.get("off_topic"):
            off_topic_list.append({
                "source_id": source.id,
                "source_file": os.path.basename(source.file),
                "page": page["numero"],
                "text": page_text,
                "macro_id": None,
                "immagini": page.get("immagini") or [],
            })
            continue

        if page.get("unplaced"):
            unplaced_list.append({
                "source_id": source.id,
                "source_file": os.path.basename(source.file),
                "page": page["numero"],
                "text": page_text,
                "macro_id": assigned_macros[0] if assigned_macros else None,
                "immagini": page.get("immagini") or [],
            })

        for uid in assigned_units:
            pages_by_unit.setdefault(uid, []).append(page_info)
        for mid in assigned_macros:
            pages_by_macro.setdefault(mid, []).append(page_info)

        if enabled and page.get("immagini"):
            for img_rel in page["immagini"]:
                img_path = page_image_path(source.impronta, img_rel)
                if fs.isfile(img_path):
                    with fs.open(img_path, "rb") as stream:
                        data = stream.read()
                    h = compute_image_hash(data)
                    fn = save_raw_image(lesson_dir, data, h, ext=image_ext(data))
                    desc = descriptions.setdefault(h, {
                        "filename": fn,
                        "source": f"material:{source.id}:{page['numero']}",
                        "alt_text": page_alt(source.file, page["numero"], page.get("titolo"), single_page=file_type(source.file) == "immagine"),
                    })
                    if page_text.strip() and not (desc.get("ocr_text") or desc.get("summary_keywords")
                                                  or desc.get("visual_elements")):
                        desc["ocr_text"] = page_text  # già letta: non è «Da descrivere»
                    if page.get("unplaced"):
                        desc["unplaced"] = True
                        desc["alt_text"] = "Materiale non collocato"
                    elif assigned_units or assigned_macros:
                        desc.pop("unplaced", None)
                        append_page_placements(units_placement, macros_placement, h,
                                               assigned_units, assigned_macros)

    save_image_descriptions(lesson_dir, descriptions)

    state = {
        "units": units_placement if enabled else {},
        "macros": macros_placement if enabled else {},
        "pages_by_unit": pages_by_unit,
        "pages_by_macro": pages_by_macro,
        "unplaced": unplaced_list,
        "off_topic": off_topic_list,
    }
    _write_json(lesson_dir, STATE_FILE, state)

    placement = load_image_placement(lesson_dir) or {"macros": {}, "units": {}, "carousel": False}
    # Si tolgono soltanto le immagini messe dall'assegnazione precedente (anche quella della
    # 4.2.5, sotto le macro): le immagini a mano o dal web restano dove sono.
    old_macros = previous_state.get("macros", {}) or {}
    old_units = previous_state.get("units", {}) or {}
    new_macros = {mid: [h for h in hashes if h not in old_macros.get(mid, [])]
                  for mid, hashes in placement.get("macros", {}).items()}
    new_units = {uid: [h for h in hashes if h not in old_units.get(uid, [])]
                 for uid, hashes in placement.get("units", {}).items()}
    if enabled:
        for mid, h_list in macros_placement.items():
            existing = new_macros.setdefault(mid, [])
            existing.extend(h for h in h_list if h not in existing)
        for uid, h_list in units_placement.items():
            existing = new_units.setdefault(uid, [])
            existing.extend(h for h in h_list if h not in existing)
    save_image_placement(lesson_dir, macros=new_macros, units=new_units, carousel=placement.get("carousel", False))

    return state


def clear_material_context(lesson_dir: str) -> None:
    """Assegnazione non riuscita: nessuna pagina va nel contesto (le immagini restano)."""
    state = _read_json(lesson_dir, STATE_FILE)
    if state.get("pages_by_unit") or state.get("pages_by_macro") or state.get("unplaced") or state.get("off_topic"):
        state.update(pages_by_unit={}, pages_by_macro={}, unplaced=[], off_topic=[])
        _write_json(lesson_dir, STATE_FILE, state)


class MaterialContext(str):
    by_reliability: Dict[str, str]

    def __new__(cls, content: str, by_reliability: Optional[Dict[str, str]] = None):
        obj = super().__new__(cls, content)
        obj.by_reliability = by_reliability or {}
        return obj


def material_context_for_unit(lesson_dir: str, unit_id: str, macro_id: str) -> str:
    """
    Restituisce il testo dei materiali assegnati a una sottounità (MF1d):
    solo il testo delle sue pagine e di quelle assegnate alla sua unità madre.
    """
    from rt.pipeline.unit_media import media_context_for_unit
    media_text = media_context_for_unit(lesson_dir, unit_id, macro_id)
    state = _read_json(lesson_dir, STATE_FILE)
    if not state:
        return MaterialContext(media_text, by_reliability={"normale": media_text}) if media_text else ""
    pages_by_unit = state.get("pages_by_unit", {})
    pages_by_macro = state.get("pages_by_macro", {})

    items: List[Dict[str, Any]] = []
    # Prima le pagine della macro unità
    items.extend(pages_by_macro.get(str(macro_id), []))
    # Poi le pagine specifiche della sottounità
    items.extend(pages_by_unit.get(str(unit_id), []))

    if not items:
        return MaterialContext(media_text, by_reliability={"normale": media_text}) if media_text else ""

    from rt.core.sources import load_sources
    try:
        sources = load_sources(lesson_dir, readonly=True)
        source_rel = {s.id: s.affidabilita or 'normale' for s in sources}
        source_notes = {s.id: (s.nota or '').strip() for s in sources if (s.nota or '').strip()}
    except Exception:
        source_rel = {}
        source_notes = {}

    seen = set()
    noted_sources = set()
    parts = []
    by_rel: Dict[str, List[str]] = {"alta": [], "normale": [], "bassa": []}
    for item in items:
        sid = str(item.get("source_id") or "")
        key = (item.get("source_id"), item.get("page"))
        if key in seen:
            continue
        seen.add(key)
        rel = source_rel.get(sid, "normale")
        if rel not in ("alta", "normale", "bassa"):
            rel = "normale"
        header = f"[Fonte: {item.get('source_file')}, pag. {item.get('page')}]"
        nota = source_notes.get(sid, "")
        if nota and sid not in noted_sources:
            noted_sources.add(sid)
            header += f"\nNota dello studente su questo file: «{nota}»"
        entry_text = f"{header}\n{item.get('text', '')}"
        parts.append(entry_text)
        by_rel[rel].append(entry_text)

    if media_text:
        parts.append(media_text)
        by_rel["normale"].append(media_text)
    rel_map = {k: "\n\n".join(v) for k, v in by_rel.items() if v}
    return MaterialContext("\n\n".join(parts), by_reliability=rel_map)
