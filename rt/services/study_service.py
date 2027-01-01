"""Studio (RT 4.2): le unità della lezione da leggere una alla volta, con il tratto d'audio e le
domande del pool che riguardano ciascuna. Lo usano la web app (GET /lessons/{id}/study) e il
recall."""
import os
import re
from typing import Any, Dict, List
from rt.storage import fs

_INLINE_IMAGE_RE = re.compile(r"!\[[^\]]*\]\((?:\./)?assets/images/([A-Za-z0-9_.-]+)(?:#[^)]*)?\)")


def unit_pending(pending, unit_id: str) -> Dict[str, int]:
    """Domande da porre dell'unità per tipo (le stesse di POST /recall/next?unit_id=)."""
    from rt.pipeline.recall import on_unit
    counts: Dict[str, int] = {}
    for q in pending:
        if on_unit(q, unit_id):
            from rt.services.custom_question_types import question_key
            counts[question_key(q)] = counts.get(question_key(q), 0) + 1
    return counts


def _load_document_images(lesson_dir: str):
    """Immagini posizionate nel documento (per sottounità e per sezione/macro)."""
    from rt.pipeline.image_placement import DocumentImages, images_for_document
    from rt.pipeline.outline import load_outline
    try:
        outline = load_outline(lesson_dir)
    except FileNotFoundError:
        return DocumentImages({}, False, {})
    return images_for_document(lesson_dir, outline)


def study_units(lesson_dir: str) -> List[Dict[str, Any]]:
    """Unità del draft nell'ordine della lezione: titolo (con le modifiche dell'anteprima), testo
    Markdown, inizio e fine nell'audio (secondi, da segments.json) e domande da porre."""
    from rt.pipeline.document_edits import load_document_edits, unit_title
    from rt.pipeline.ledger import load_resolved_draft
    from rt.pipeline.recall import load_recall_bank
    from rt.services.lesson_service import document_sections
    from rt.pipeline.ledger import get_pending_issues
    # Come POST /recall/next: le domande delle unità con segnalazioni aperte non si propongono.
    blocked = {iss.unit_id for iss in get_pending_issues(lesson_dir)[1]
               if iss.unit_id and not str(getattr(iss.type, "value", iss.type)).startswith("ERR_ASR")}
    pending = [q for q in load_recall_bank(lesson_dir).questions
               if q.status.value in ("pending", "asked") and not blocked.intersection(q.unit_ids)]
    draft = load_resolved_draft(lesson_dir)
    sections = {s["unit_id"]: s for s in document_sections(lesson_dir)}
    doc_images = _load_document_images(lesson_dir)
    by_unit = doc_images.by_unit
    by_macro = doc_images.by_macro
    edits = load_document_edits(lesson_dir)
    from rt.services.stamp_service import by_unit as stamps_by_unit
    stamps = stamps_by_unit(lesson_dir)
    out = []
    for u in draft.units:
        s = sections.get(u.unit_id, {})
        # Le stampe della lavagna lo Studio le mette nel punto del testo in cui sono state lasciate.
        unit_stamps = stamps.get(u.unit_id, [])
        stamp_names = {s["image"] for s in unit_stamps}
        unit_imgs = [img for img in by_unit.get(u.unit_id, []) if os.path.basename(img["filename"]) not in stamp_names]
        inline_names = set(_INLINE_IMAGE_RE.findall(u.content or ""))
        seen_names = {os.path.basename(img["filename"]) for img in unit_imgs} | inline_names
        macro_id = u.unit_id.split(".", 1)[0] if "." in u.unit_id else None
        macro_imgs: List[Dict[str, Any]] = []
        if macro_id:
            for img in by_macro.get(macro_id, []):
                name = os.path.basename(img["filename"])
                if name not in seen_names:
                    seen_names.add(name)
                    macro_imgs.append(img)
        all_imgs = unit_imgs + macro_imgs
        immagini_sezione = [os.path.basename(img["filename"]) for img in all_imgs]
        immagini_sezione_macro = [os.path.basename(img["filename"]) for img in macro_imgs]
        section_markdown = "\n\n".join(f"![{img.get('alt_text', '')}]({img['filename']})" for img in all_imgs)
        out.append({
            "immagini_sezione": immagini_sezione,
            "immagini_sezione_macro": immagini_sezione_macro,
            "start_formatted": s.get("start_formatted"),
            "stamps": unit_stamps,
            "id": u.unit_id,
            "title": unit_title(edits, u.unit_id, u.title),
            "content": section_markdown + "\n\n" + u.content if section_markdown else u.content,
            "start": s.get("start_seconds"),
            "end": s.get("end_seconds"),
            "pending": unit_pending(pending, u.unit_id),
        })
    return out


@fs.read_snapshot()
def study_lesson(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    """La lezione per lo Studio della web app: unità con l'HTML del loro testo (sanificato, come
    il documento) e quante domande ciascuna ha da porre. Titolo e materia sono nell'elenco."""
    from rt.services.documents_service import flush_pending_documents
    flush_pending_documents(lesson_dir, only_if_final_exists=True)
    from rt.core.idempotency import PhaseStatus, check_phase_status
    from rt.core.markdown_render import markdown_parser
    from rt.services.lesson_service import _unit_key_concepts, lesson_audio_file
    from rt.services.study_progress_service import list_units
    from rt.services import question_types
    suggested = question_types.suggestions(lesson_dir)
    progress = {row["unit_id"]: row for row in list_units(lesson_id)}
    ready = check_phase_status(lesson_dir, "rewrite")[0] == PhaseStatus.VALID
    md = markdown_parser()
    units = []
    if ready:
        concepts = _unit_key_concepts(lesson_dir)
        for unit in study_units(lesson_dir):
            units.append({**{k: unit[k] for k in ("id", "title", "start", "end", "pending", "immagini_sezione", "immagini_sezione_macro", "start_formatted", "stamps")},
                          "suggested_qtype": suggested.get(unit["id"]),
                          "html": md.render(unit["content"]), "markdown": unit["content"], "questions": sum(unit["pending"].values()),
                          "key_concepts": concepts.get(unit["id"], []),
                          **{k: v for k, v in progress.get(unit["id"], {}).items() if k != "unit_id"}})
    return {"id": lesson_id, "suggestions": question_types.enabled(), "ready": ready, "has_audio": lesson_audio_file(lesson_dir) is not None, "units": units}
