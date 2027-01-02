"""
rt.api.schemas
Schemi Pydantic delle risposte e delle richieste dell'API (compaiono nell'OpenAPI e da lì nel
client generato della SPA).
"""
from datetime import date, datetime
from typing import Annotated, Union, Any, Dict, List, Literal, Optional
from rt.services.study_progress_service import StudyStatus
from rt.core.models import Anchor, ASRRiskSegment, RecallOutcome

# Tipi di domanda; "mista" (solo per pescare la prossima domanda) li alterna tutti.
QuestionType = str
NextQuestionType = str

from pydantic import BaseModel, Field, field_validator


class LessonExportRequest(BaseModel):
    ids: List[int] = Field(min_length=1, description="Id delle lezioni")
    format: Literal["markdown", "zip", "sources", "pdf"] = "markdown"
    name: str = Field("lezioni", max_length=120, description="Nome del file scaricato (senza estensione)")
    study: bool = Field(False, description="Include lo stato di studio negli archivi completi")
    defaults: bool = Field(False, description="PDF: usa le impostazioni predefinite e lascia le immagini al loro posto")
    merge: bool = Field(False, description="PDF: un solo file con tutte le lezioni, nell'ordine di ids")


PdfMargin = Annotated[int, Field(ge=5, le=60)]


class PdfOptions(BaseModel):
    """Aspetto dei PDF esportati (preferenza pdf.opzioni). I predefiniti sono l'impaginazione di sempre."""
    format: Literal["A4", "A5", "Letter"] = "A4"
    margin_top: PdfMargin = 20
    margin_right: PdfMargin = 18
    margin_bottom: PdfMargin = 18
    margin_left: PdfMargin = 18
    font: str = Field("predefinito", max_length=40)
    size: float = Field(10.5, ge=7, le=20, description="Dimensione del testo, in punti")
    line: float = Field(1.5, ge=1, le=2.4)
    justify: bool = True
    section_break: bool = Field(False, description="Ogni sezione comincia su una pagina nuova")
    images: bool = True
    captions: bool = True
    timecodes: bool = True
    page_numbers: bool = True


class PdfAnchor(BaseModel):
    i: int = Field(ge=0, description="Posizione del blocco nel documento; il numero dei blocchi = in fondo")
    t: str = Field("", max_length=60, description="Inizio del testo del blocco: lo ritrova se il documento cambia")


class PdfImagePlace(BaseModel):
    side: Literal["left", "center", "right"] = "center"
    width: int = Field(50, ge=15, le=100, description="Larghezza in % del testo")
    before: Optional[PdfAnchor] = Field(None, description="Blocco davanti a cui sta; assente = al suo posto")
    off: bool = Field(False, description="Tolta dal PDF")


class PdfPreviewRequest(BaseModel):
    session: str = Field(pattern=r"^[A-Za-z0-9-]{8,64}$", description="Una per ogni apertura dell'anteprima: una nuova rilegge il documento")
    options: PdfOptions = Field(default_factory=PdfOptions)
    images: Dict[str, PdfImagePlace] = Field(default_factory=dict, max_length=2000)


class PdfPageSize(BaseModel):
    width: float
    height: float


class PdfRect(BaseModel):
    """Riquadro sul foglio, in punti dall'angolo in alto a sinistra."""
    page: int
    x: float
    y: float
    width: float
    height: float


class PdfPreviewBlock(PdfRect):
    i: int
    t: str


class PdfPreviewImage(BaseModel):
    key: str
    label: str
    rect: Optional[PdfRect] = Field(None, description="Assente se l'immagine non è nel PDF")


class PdfPreview(BaseModel):
    id: str
    pages: List[PdfPageSize]
    blocks: List[PdfPreviewBlock]
    images: List[PdfPreviewImage]
    block_count: int
    fonts: List[str] = Field(description="Caratteri disponibili sul computer che crea i PDF")


class LessonExportFileItem(BaseModel):
    name: str
    size: int


class RecentExport(BaseModel):
    id: str
    lesson_id: Optional[int] = Field(None, description="Assente se l'esportazione riguarda più lezioni")
    format: Literal["pdf", "zip", "sources", "markdown"]
    name: str
    files: int
    skipped: int = Field(0, description="Lezioni saltate perché senza documento finale")
    size: int
    created_at: datetime


class LessonMetadataUpdate(BaseModel):
    titolo: Optional[str] = Field(None, max_length=180)
    materia: Optional[str] = Field(None, max_length=80)
    data: Optional[str] = None
    ora: Optional[str] = None
    docente: Optional[str] = Field(None, max_length=180)
    commento_ia: Optional[str] = None

    @field_validator('titolo', 'materia', 'data', 'ora', 'docente')
    @classmethod
    def validate_metadata(cls, value, info):
        if value is None or any(ord(c) < 32 for c in value):
            raise ValueError('Il campo deve essere una stringa su una sola riga.')
        value = value.strip()
        if info.field_name in ('titolo', 'materia') and not value:
            raise ValueError('Il campo non può essere vuoto.')
        if info.field_name == 'data':
            from datetime import date
            import re
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
                raise ValueError('Data non valida: usa AAAA-MM-GG.')
            date.fromisoformat(value)
        if info.field_name == 'ora' and value:
            import re
            if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', value):
                raise ValueError('Ora non valida: usa HH:MM.')
        return value.upper() if info.field_name == 'materia' else value

    @field_validator('commento_ia')
    @classmethod
    def validate_commento_ia(cls, value):
        if value is None:
            return ''
        value = value.replace('\r\n', '\n').strip()
        if len(value) > 4000:
            raise ValueError("Il commento per l'IA può contenere al massimo 4000 caratteri.")
        return value


class LessonSummary(BaseModel):
    id: int
    folder_name: str
    path: str
    data: str = ""
    ora: str = ""
    materia: str = ""
    titolo: str = ""
    argomenti: str = ""
    docente: str = ""
    commento_ia: Optional[str] = None
    is_sample: bool = False
    state: Optional[str] = Field(None, description="Stato effettivo del workflow (come 'rt status')")
    phases: Dict[str, str] = Field(description="fase -> VALID | PARTIAL | STALE | MISSING | INVALID")
    pending_issues: int = 0
    cost_usd: Optional[float] = None
    unit_count: Optional[int] = Field(None, description="Unità della scaletta (null se non c'è ancora)")
    duration_seconds: Optional[float] = Field(None, description="Durata dell'audio della lezione, se nota")
    recall_questions: int = Field(0, description="Domande di recall nel pool della lezione")
    recall_pending: int = Field(0, description="Domande del pool non ancora poste (da fare)")
    study_learned: int = Field(0, description="Unità apprese nella scaletta attuale")
    study_ignored: int = Field(0, description="Unità ignorate nella scaletta attuale")
    study_learning: int = Field(0, description="Unità in apprendimento nella scaletta attuale")
    study_custom: Dict[str, int] = Field(default_factory=dict, description="Unità per stato personalizzato (già contate in study_learning)")
    study_last_at: Optional[datetime] = Field(None, description="Ultima lettura o cambio di stato nella scaletta attuale")
    pipeline_at: Optional[datetime] = Field(None, description="Ultima esecuzione di scaletta, rielaborazione o documento dalla pipeline")
    media_count: int = Field(0, description="Numero di media/immagini della lezione")
    error: Optional[str] = None
    error_message: Optional[str] = None


class PhaseWarning(BaseModel):
    code: str = Field(description="review_missing | review_stale | review_partial | review_invalid | "
                                  "pending_issues | orphan_issues | decision_not_applied | check_failed")
    message: str = Field(description="Testo per l'utente (italiano)")
    count: Optional[int] = Field(None, description="Numero di issue, se l'avviso le conta")


class ManualValidation(BaseModel):
    at: str = Field(description="Quando è stata validata (ISO 8601, ora locale)")
    actor: Optional[str] = None
    channel: Optional[str] = Field(None, description="cli | api")
    previous_status: Optional[str] = Field(None, description="Stato della fase prima della validazione")
    previous_reason: Optional[str] = None


class PhaseState(BaseModel):
    phase: str
    status: str
    reason: str
    warnings: List[PhaseWarning] = Field(
        default_factory=list,
        description="Solo per build: avvisi di integrità della revisione (review non aggiornata o "
                    "incompleta, issue da valutare, issue orfane). Non bloccano il build: la web li "
                    "mostra nel dialogo di conferma.")
    manual_validation: Optional[ManualValidation] = Field(
        None, description="Presente se la fase è stata validata a mano (senza rieseguirla) e non "
                          "è stata più eseguita da allora")


class PhaseValidationResult(BaseModel):
    phase: str
    previous_status: str
    previous_reason: str
    status: str
    reason: str
    changed: bool = Field(description="False se la fase era già valida (nessuna modifica)")


class LessonAction(BaseModel):
    available: bool
    reason: Optional[str] = Field(None, description="Cosa manca, se non disponibile")
    preview: bool = Field(False, description="Per i download: l'export è l'anteprima dalla bozza, "
                                             "non il documento finale")


class LessonActions(BaseModel):
    recall: LessonAction
    images: LessonAction
    export_markdown: LessonAction
    export_zip: LessonAction


class ReviewProgress(BaseModel):
    reviewed: int
    total: int
    completed_once: bool = False


class LessonNotice(BaseModel):
    id: str
    message: str
    link: Optional[str] = None
    link_label: Optional[str] = None


class LessonDetail(LessonSummary):
    review_progress: Optional[ReviewProgress] = None
    phase_report: List[PhaseState]
    segment_count: int = 0
    outline_approved: bool = False
    has_audio: bool = False
    cost: Optional[Dict[str, Any]] = Field(None, description="Stesso report di 'rt cost --json'")
    actions: Optional[LessonActions] = Field(
        None, description="Recall, immagini e download: disponibili dopo il rewrite, senza build")
    notices: List[LessonNotice] = Field(default_factory=list, description="Avvisi sulla lezione chiudibili dall'utente")


class UnitState(BaseModel):
    unit_id: str
    state: Literal["valid", "stale", "missing", "excluded"]
    edited_at: Optional[str] = Field(None, description="Data dell'ultima modifica a mano del testo")


class PhaseReport(BaseModel):
    phases: List[PhaseState]
    unit_states: Dict[str, List[UnitState]] = Field(
        default_factory=dict,
        description="Per 'rewrite' e 'review': stato di ogni unità (da aggiornare o valida) e modifiche a mano")
    outline_validation: Optional[Dict[str, Any]] = Field(None, description="Come 'rt validate-outline'")
    draft_validation: Optional[Dict[str, Any]] = Field(None, description="Come 'rt validate-draft'")
    validation_error: Optional[str] = None


class DocumentSection(BaseModel):
    immagini_sezione: List[str] = Field(default_factory=list)
    unit_id: str
    title: str
    start_segment_id: str
    end_segment_id: str
    start_seconds: Optional[float] = None
    end_seconds: Optional[float] = None
    start_formatted: Optional[str] = None
    relevance: Optional[Literal["organizational", "no_content"]] = None
    speech_segments: Optional[List[List[float]]] = Field(None, description="Tratti di parlato [inizio, fine] in secondi per la linea audio")
    key_concepts: List[str] = Field(default_factory=list, description="Keywords dell'unità dalla scaletta (vuoto se mancano)")


class LessonDocument(BaseModel):
    final: bool = Field(description="True se è il documento di 'rt build' ed è aggiornato, False se "
                                    "anteprima dal draft (quello che il build produrrebbe ora)")
    pending: bool = Field(False, description="True se la lezione non ha ancora un documento: "
                                             "il Markdown è solo il testo che lo spiega")
    markdown: str
    html: str = Field(description="HTML sanificato (l'HTML grezzo del Markdown è escapato)")
    sections: List[DocumentSection] = Field(description="Timecode per unità, da segments.json")


class UnitRelevanceItem(BaseModel):
    review_included: bool = Field(description="Unità inclusa nella verifica secondo la regola condivisa del classificatore")
    unit_id: str
    title: str
    content: str
    prediction: Optional[Literal["didactic", "organizational", "no_content"]] = None
    confidence: Optional[float] = None
    label: Optional[str] = Field(None, description="Etichetta RT assegnata dalla mappatura del classificatore")
    answer: Optional[Dict[str, Any]] = Field(None, description="Risposta completa del classificatore (scelta, confidenza, tutte le probabilità)")
    override: Optional[Literal["didactic", "organizational", "no_content"]] = None
    effective: Literal["didactic", "organizational", "no_content"]
    error: Optional[str] = None
    stale: bool = False
    corrected_at: Optional[str] = None
    corrected_by: Optional[str] = None
    prior_override: Optional[Literal["didactic", "organizational", "no_content"]] = None
    recall_assessment: Optional[Dict[str, Any]] = None


class UnitRelevanceSummary(BaseModel):
    total: int = Field(0, description="Unità della bozza")
    classified: int = Field(0, description="Unità con una classificazione valida per il testo e la configurazione attuali")
    errors: int = Field(0, description="Unità la cui classificazione non è riuscita (passano comunque)")
    stale: int = Field(0, description="Unità classificate con un testo o una configurazione diversi")
    missing: int = Field(0, description="Unità mai classificate")
    corrected: int = Field(0, description="Unità corrette dall'utente")
    excluded: int = Field(0, description="Unità la cui classe effettiva non è didattica")
    by_outcome: Dict[str, int] = Field(default_factory=dict, description="Unità classificate per classe RT")
    by_label: Dict[str, int] = Field(default_factory=dict, description="Unità classificate per etichetta del classificatore")
    last_run_at: Optional[str] = Field(None, description="Ultima classificazione valida (ISO, UTC)")
    model: Optional[str] = Field(None, description="Modello dell'ultima classificazione, se registrato")
    last_run_mode: Optional[str] = None


class UnitRelevanceOverview(BaseModel):
    view: Literal["draft", "resolved"] = "draft"
    mode: Literal["disabled", "shadow", "active"]
    units: List[UnitRelevanceItem]
    summary: UnitRelevanceSummary = Field(default_factory=UnitRelevanceSummary)


class UnitRelevanceRun(BaseModel):
    force: bool = Field(False, description="Riclassifica anche le unità già etichettate con il testo e la configurazione attuali")
    mock: bool = Field(False, description="Modalità prova: nessuna chiamata al classificatore")


class UnitRelevanceOverride(BaseModel):
    category: Optional[Literal["didactic", "organizational", "no_content"]] = None


class DocumentEditIn(BaseModel):
    markdown: str = Field(description="Markdown dell'anteprima modificato (senza frontmatter)")
    lease_token: Optional[str] = None


class DocumentEditLease(BaseModel):
    token: str
    expires: Optional[str] = Field(None, description="Scadenza (ISO, UTC) se l'editor non rinnova la sessione")
    lease_id: Optional[str] = Field(None, description="Identificativo breve della sessione di modifica")
    acquired_at: Optional[str] = Field(None, description="Inizio della sessione di modifica (ISO, UTC)")
    recovered: bool = Field(False, description="True se la richiesta ha sostituito la sessione di un'altra scheda")
    previous_lease_id: Optional[str] = None
    previous_acquired_at: Optional[str] = None


class DocumentEditProblem(BaseModel):
    line: Optional[int] = Field(None, description="Riga del Markdown (da 1), se l'errore ne ha una")
    message: str


class DocumentEditCheck(BaseModel):
    html: str = Field(description="HTML sanificato del Markdown in modifica")
    errors: List[DocumentEditProblem] = Field(description="Errori che impedirebbero il salvataggio")


class DocumentPipelineVersion(BaseModel):
    available: bool
    modified_units: int


class DocumentRestoreIn(BaseModel):
    lease_token: Optional[str] = None


class DocumentRestoreResult(BaseModel):
    modified_units: int
    units_changed: List[str]
    build_status: str
    build_reason: str


class DocumentEditResult(BaseModel):
    changed: bool = Field(description="False se il Markdown era uguale all'anteprima")
    units_changed: List[str] = Field(description="Unità il cui testo è cambiato nella bozza")
    build_status: str = Field(description="Stato del documento finale dopo il salvataggio (STALE se va ricreato)")
    build_reason: str
    orphan_issues: List[str] = Field(description="Issue il cui testo non è più nella bozza")
    markdown: Optional[str] = Field(default=None, description="Markdown normalizzato come lo conserva il server")


class Waveform(BaseModel):
    ready: bool = Field(description="False mentre il calcolo è in corso: riprova tra poco")
    peaks: List[int] = Field(description="Livelli 3-72, circa 300 barre; vuoto se ffmpeg manca")


class OutlineUnit(BaseModel):
    id: str
    title: str
    key_concepts: List[str] = []
    start_segment_id: str
    end_segment_id: str


class OutlineMacro(BaseModel):
    id: str
    title: str
    units: List[OutlineUnit]


class Outline(BaseModel):
    lesson_title: str
    macro_sections: List[OutlineMacro]
    generated_topics: List[str] = Field(default_factory=list, description="Argomenti generati dall'IA, uno per voce")
    approval: Optional[Dict[str, Any]] = None
    approved: bool
    expires_at: Optional[str] = None
    timer_seconds: Optional[int] = None
    timer_suspended: bool = False


class IssueContext(BaseModel):
    asr_segments: Optional[List[ASRRiskSegment]] = None
    timecode: str
    unit_info: Optional[str] = None
    unit_content: Optional[str] = None
    start_segment_id: Optional[str] = None
    end_segment_id: Optional[str] = None
    start_s: Optional[float] = None
    end_s: Optional[float] = None


class Decision(BaseModel):
    anchor: Optional[Anchor] = None
    issue_id: str
    decision: str
    resolved_text: Optional[str] = None
    resolved_by: str = "user"
    timestamp: str
    notes: Optional[str] = None
    channel: Optional[str] = None
    actor: Optional[str] = None


class IssueItem(BaseModel):
    quote_status: Optional[Literal["found", "changed"]] = Field(None, description="Stato della citazione nel testo risolto, per le issue aperte o da riconfermare")
    needs_reconfirmation: bool = Field(False, description="La decisione resta registrata ma il tratto non si ritrova")
    fix_text: Optional[str] = Field(None, description="Sostituzione letterale; null se assente")
    issue: Dict[str, Any] = Field(description="ScienceIssue (science_issues.json)")
    context: Optional[IssueContext] = None
    decision: Optional[Decision] = None


class IssueList(BaseModel):
    pending: int
    total: int
    review_complete: bool
    items: List[IssueItem]


class JobCost(BaseModel):
    cost_usd: float
    calls: int


class LessonCost(BaseModel):
    id: int
    folder_name: str
    cost_usd: float
    calls: int
    has_unknown_cost: bool = False


class CostSummary(BaseModel):
    total_cost_usd: float
    total_calls: int
    by_job: Dict[str, JobCost]
    lessons: List[LessonCost]


# ---------------------------------------------------------------- scritture

class OutlineRevision(BaseModel):
    feedback: str = Field(min_length=1, description="Cosa cambiare nell'outline")
    mock: bool = False


class DecisionRequest(BaseModel):
    decision: Literal["accepted", "rejected", "edited"]
    text: Optional[str] = Field(None, description="Testo corretto (obbligatorio per 'edited')")
    notes: Optional[str] = None


class UndoRequest(BaseModel):
    issue_id: str


class Message(BaseModel):
    message: str


# ---------------------------------------------------------------- job

class Job(BaseModel):
    id: str
    type: str
    state: str = Field(description="queued | running | waiting_for_decision | waiting_for_provider | succeeded | failed | cancelled")
    lesson_id: Optional[int] = None
    lesson_path: Optional[str] = None
    lesson_title: Optional[str] = None
    payload: Dict[str, Any] = {}
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    error_message: Optional[str] = None
    progress: Optional[Dict[str, Any]] = None
    decision: Optional[Dict[str, Any]] = Field(None, description="Decisione attesa (DecisionRequired) se waiting_for_decision")
    attempts: int = 0
    cancel_requested: bool = False
    dismissed: bool = False
    created_by: Optional[str] = None
    created_at: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    retry_of: Optional[str] = Field(None, description="Job fallito di cui questo è il nuovo tentativo (Riprova)")
    retried_by: Optional[str] = Field(None, description="Job nuovo creato con Riprova da questo job fallito")


class JobAccepted(BaseModel):
    job_id: str
    type: str
    state: str
    lesson_id: Optional[int] = None
    worker_available: bool = Field(description="False se nessun 'rt worker' è attivo: il job resta in coda")
    retry_of: Optional[str] = None


class JobEvent(BaseModel):
    id: int
    job_id: str
    type: str
    payload: Dict[str, Any] = {}
    created_at: Optional[str] = None


class UploadInventoryItem(BaseModel):
    id: str
    state: Literal["active", "referenced", "orphan"]
    job_ids: List[str]
    files: int
    modified_at: str


class ReviewPartSelection(BaseModel):
    unit_id: str = Field(min_length=1)
    anchor: Anchor


class JobRequest(BaseModel):
    type: Literal["run_pipeline", "run_phase", "review_part"] = "run_pipeline"
    parts: Optional[List[ReviewPartSelection]] = Field(None, description="review_part: una selezione ancorata per ogni unità toccata")
    phase: Optional[Literal["prepare", "outline", "rewrite", "review", "build"]] = Field(
        None, description="Obbligatoria per run_phase")
    unit: Optional[str] = Field(None, description="Rewrite o review: una sola unità")
    units: Optional[List[str]] = Field(None, description="Rewrite o review: unità selezionate (lista multipla)")
    unit_media: bool = Field(True, description="Rielaborazione: usa come contesto le immagini messe dall'utente nelle unità")
    extra_prompt: Optional[str] = Field(None, max_length=10000, description="Istruzioni aggiuntive per outline, rewrite o review")
    force: bool = False
    skip_prefilter: bool = Field(False, description="Review: esegue il revisore senza il classificatore preventivo")
    include_excluded: bool = Field(False, description="Review di una sola unità: ignora l'esclusione didattica per questa esecuzione")
    mock: bool = False
    with_review: bool = False
    with_enrichment: Optional[bool] = Field(None, description="Esegue l'arricchimento didattico alla fine della pipeline")
    auto_accept: bool = False
    rename: bool = True
    parent_context: bool = Field(False, description="Review di unità: le altre subunità della stessa unità vanno al "
                                                    "revisore come contesto (Verifica questa parte)")
    mock_fail_once: Optional[Literal["rewrite", "review"]] = Field(
        None, description="Solo con mock=true, per i test: la prima unità di questa fase fallisce una volta "
                          "con una risposta fuori schema (poi Riprova va a buon fine)")


class WorkerInfo(BaseModel):
    id: str
    hostname: Optional[str] = None
    pid: Optional[int] = None
    platform: Optional[str] = None
    job_types: List[str] = []
    current_job_id: Optional[str] = None


class CredentialTest(BaseModel):
    credential: str
    model: str
    provider: Optional[str] = None
    base_url: Optional[str] = None
    mock: bool = False


# ---------------------------------------------------------------- recall

class RecallRoundRecord(BaseModel):
    answer_text: str
    is_voice: bool = False
    dont_know: bool = False
    covered: List[int] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
    at: str


class RecallSavedEvaluation(BaseModel):
    answer_text: str
    evaluation: str
    outcome: Optional[Literal["corretta", "parziale", "sbagliata"]] = None
    correttezza: Optional[int] = None
    completezza: Optional[int] = None
    attinenza: Optional[int] = None
    domanda_followup: Optional[str] = None
    parte_mancante: Optional[str] = None
    followup_question: Optional[str] = None
    followup_answer: Optional[str] = None
    followup_evaluation: Optional[str] = None
    followup_correttezza: Optional[int] = None
    followup_completezza: Optional[int] = None
    followup_attinenza: Optional[int] = None
    rounds: List[RecallRoundRecord] = Field(default_factory=list)
    points_covered: List[int] = Field(default_factory=list)
    points_unknown: List[int] = Field(default_factory=list)
    points_opened_before_answer: bool = False
    grade: Optional[int] = None
    errors: List[str] = Field(default_factory=list)


class RecallQuestion(BaseModel):
    precedente: bool = Field(False, json_schema_extra=lambda schema: schema.pop("default", None))
    saved_evaluation: Optional[RecallSavedEvaluation] = None
    evaluation_job_id: Optional[str] = None
    custom_type: Optional[str] = None
    remaining: Optional[int] = Field(None, ge=0, description="Domande pendenti dopo quella restituita, con gli stessi filtri di next")
    outcome: Optional[Literal["corretta", "parziale", "sbagliata"]] = None
    id: str
    type: str
    unit_ids: List[str]
    question_text: str
    options: Optional[List[str]] = None
    punti: Optional[List[str]] = None
    lesson_title: Optional[str] = None
    discard_reasons: List[str] = Field(default_factory=list)
    comment: Optional[str] = None
    status: str
    asked_at: Optional[str] = None
    correct_index: Optional[int] = None
    explanation: Optional[str] = None
    da_verificare: bool = False


class RecallQuestionDetail(RecallQuestion):
    created_at: Optional[str] = None
    classifier_level: Optional[int] = None
    vote: Optional[str] = Field(None, description="up | down | lightning")
    esito: Optional[Literal["corretta", "sbagliata"]] = Field(None, description="Esito calcolato dell'ultima risposta (null = mai risposta)")
    punteggi: Optional[Dict[str, int]] = Field(None, description="Punteggi dell'ultima valutazione (correttezza, completezza, attinenza)")
    grade: Optional[int] = Field(None, description="Voto in trentesimi (31 = 30 e lode)")


class RecallQuestionList(BaseModel):
    questions: List[RecallQuestionDetail]
    unit_titles: Dict[str, str] = Field(default_factory=dict, description="unità -> titolo, per le unità delle domande")


class RecallQuestionDelete(BaseModel):
    question_ids: List[str] = Field(min_length=1, max_length=2000)


class RecallDeleted(BaseModel):
    deleted: int


class RecallOverview(BaseModel):
    legacy_pending: int = 0
    evaluated_empty: int = 0
    questions: Dict[str, Dict[str, int]] = Field(description="tipo -> stato -> numero")
    answers: int
    refill_thresholds: Dict[str, int] = Field(default_factory=dict,
                                              description="tipo -> domande da porre a cui il pool si rifornisce")


class RecallUnit(BaseModel):
    unit_id: str
    title: str
    category: Optional[str] = Field(None, description="didactic | organizational | no_content; null se non classificata")
    score: Optional[float] = Field(None, description="Score del classificatore (0-2)")
    level: Optional[int] = Field(None, description="Livello: 0 nessuna domanda, 1 una, 2 più domande")
    confidence: Optional[float] = None
    error: Optional[str] = None
    suggested: bool = Field(description="Rilevante secondo il classificatore: selezionata di predefinito")
    selected: bool


class RecallUnits(BaseModel):
    units: List[RecallUnit]
    custom: bool = Field(description="La selezione è stata cambiata dall'utente")
    classifier: str = Field(description="Modo del classificatore: disabled | shadow | active")
    selected: int


class StudyStatusUpdate(BaseModel):
    status: StudyStatus


class StatusUsage(BaseModel):
    count: int


class StudyPredictionScores(BaseModel):
    copertura: int
    correttezza: int
    attinenza: int


class StudyPrediction(BaseModel):
    unit_id: str
    text: str
    is_voice: bool = False
    scores: StudyPredictionScores
    source: str = Field(description="decision | llm | mock: chi ha dato i punteggi")
    created_at: str


class StudyPredictionList(BaseModel):
    units: Dict[str, StudyPrediction] = Field(default_factory=dict, description="Previsioni fatte prima di leggere")
    recalls: Dict[str, StudyPrediction] = Field(default_factory=dict, description="Racconti a memoria dopo la lettura («Ora dillo tu»)")


class StudyPredictionIn(BaseModel):
    text: str = Field(min_length=1, max_length=6000)
    is_voice: bool = False
    kind: Literal["previsione", "richiamo"] = "previsione"
    mock: bool = False


class StudyPauseState(BaseModel):
    state: Literal["ready", "running"]
    ready_at: Optional[str] = None
    started_at: Optional[str] = None
    ends_at: Optional[str] = None


class StudySessionView(BaseModel):
    id: str
    unit_ids: List[str] = Field(description="Unità della sessione, nell'ordine della lezione")
    created_at: Optional[str] = None
    completed_at: Optional[str] = Field(None, description="Quando ogni unità ha avuto uno stato durante la sessione")
    pause_minutes: Optional[int] = Field(None, description="Pausa in fondo alla sessione; null: senza pausa")
    pause_seconds: Optional[int] = Field(None, description="Durata esatta della pausa; pause_minutes è arrotondato per eccesso")
    active_seconds: int = Field(0, description="Tempo attivo di lettura sulle unità della sessione")
    estimate_minutes: float = 0
    done_unit_ids: List[str] = Field(default_factory=list, description="Unità che hanno avuto uno stato durante la sessione")
    excluded_unit_ids: List[str] = Field(default_factory=list, description="Unità ignorate (o con stati «Salta in Studio» non appresi) già prima: non contano")
    pause: Optional[StudyPauseState] = None


class StudyPastPause(BaseModel):
    state: Literal["running", "done", "skipped"]
    minutes: Optional[int] = None
    seconds: Optional[int] = None
    started_at: Optional[str] = None
    ends_at: Optional[str] = None
    ended_at: Optional[str] = None


class StudySessionDone(BaseModel):
    id: Optional[str] = None
    unit_ids: List[str] = Field(default_factory=list)
    created_at: Optional[str] = None
    started_at: Optional[str] = Field(None, description="Primo tempo di studio contato (o, se manca, quando la sessione è stata fissata)")
    completed_at: Optional[str] = None
    active_seconds: int = 0
    estimate_minutes: Optional[float] = None
    pause_minutes: Optional[int] = None
    pause_seconds: Optional[int] = None
    pause_done: bool = False
    interrupted: bool = Field(default=False, description="Chiusa prima che tutte le sue unità avessero uno stato")
    closed_at: Optional[str] = None
    pause: Optional["StudyPastPause"] = Field(None, description="La pausa partita in questa sessione: in corso, finita o saltata")


class StudyReadingRate(BaseModel):
    wpm: float = Field(description="Ritmo usato per le stime (parole al minuto)")
    source: Literal["impostata", "tuo-ritmo", "lezione"]
    speed: int = Field(description="Velocità impostata nelle Impostazioni")
    lesson_samples: int = 0


class StudyPlan(BaseModel):
    session: Optional[StudySessionView] = None
    history: List[StudySessionDone] = Field(default_factory=list, description="Sessioni finite, dalla prima")
    estimates: Dict[str, float] = Field(default_factory=dict, description="Minuti stimati per unità")
    studied: Dict[str, float] = Field(default_factory=dict, description="Secondi di studio misurati per unità")
    rate: StudyReadingRate
    lesson_complete: bool = Field(description="Tutte le unità che contano sono apprese (o con uno stato che vale come appresa)")
    summary_seen: bool = False
    compass: Literal["normale", "pausa", "riepilogo"] = Field(description="Colore della bussola: pausa = gialla, riepilogo = verde")
    now: str


class StudySessionIn(BaseModel):
    first: str = Field(min_length=1, max_length=64)
    last: str = Field(min_length=1, max_length=64)
    pause_minutes: Optional[int] = Field(None, ge=0, le=180, description="0 o null: senza pausa (null su una sessione aperta: invariata)")


class StudyPauseIn(BaseModel):
    minutes: Optional[int] = Field(None, ge=0, le=180, description="0 o null: toglie la pausa")
    seconds: Optional[int] = Field(None, ge=0, le=10800, description="Durata esatta: se c'è, vale al posto di minutes")


class SystemIdle(BaseModel):
    seconds: Optional[float] = Field(default=None, description="Secondi senza mouse e tastiera; null dove non si sa")


class StudyTimeIn(BaseModel):
    unit_id: str = Field(min_length=1, max_length=64)
    seconds: float = Field(gt=0, le=120)
    ago: float = Field(0, ge=0, le=86400, description="Secondi passati da quando questo tempo è finito")
    client: str = Field("", max_length=64, description="La pagina che lo manda: due dispositivi insieme contano una volta sola")


class DeleteStatusResult(BaseModel):
    reassigned: int


class StudyProgress(StudyStatusUpdate):
    unit_id: str
    status_at: Optional[datetime] = None
    last_read_at: Optional[datetime] = None


SuggestedQuestionType = str


class BoardView(BaseModel):
    """Riquadro della lavagna, in coordinate del foglio."""
    x: float
    y: float
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class StampPlace(BaseModel):
    unit_id: str = Field(max_length=100)
    offset: int = Field(ge=0, description="Punto del testo dell'unità, in caratteri del sorgente")
    before: str = Field("", max_length=400, description="Testo subito prima del punto: lo ritrova se l'unità cambia")
    after: str = Field("", max_length=400, description="Testo subito dopo il punto")
    side: Literal["left", "right"]
    width: int = Field(ge=40, le=4000, description="Larghezza nel testo, in pixel")
    height: int = Field(ge=40, le=4000)
    out: int = Field(0, ge=0, le=4000, description="Quanto sporge nel margine, in pixel")
    view: BoardView


class Stamp(StampPlace):
    id: str
    image: str = Field(description="Nome in assets/images (versione chiara)")
    dark: str = Field(description="Versione scura, da GET /board/files/{dark}")


class StudyUnit(BaseModel):
    stamps: List[Stamp] = Field(default_factory=list, description="Stampe della lavagna lasciate nel testo; non sono in immagini_sezione")
    immagini_sezione: List[str] = Field(default_factory=list)
    immagini_sezione_macro: List[str] = Field(default_factory=list)
    start_formatted: Optional[str] = None
    suggested_qtype: Optional[SuggestedQuestionType] = None
    id: str
    title: str
    html: str = Field(description="Testo dell'unità in HTML sanificato (come il documento)")
    markdown: Optional[str] = Field(None, description="Testo sorgente Markdown dell'unità")
    key_concepts: List[str] = Field(default_factory=list, description="Keywords dell'unità dalla scaletta (vuoto se la scaletta manca)")
    start: Optional[float] = Field(None, description="Inizio dell'unità nell'audio della lezione (secondi)")
    end: Optional[float] = Field(None, description="Fine dell'unità nell'audio della lezione (secondi)")
    pending: Dict[str, int] = Field(default_factory=dict, description="Domande da porre sull'unità, per tipo")
    questions: int = Field(description="Totale delle domande da porre sull'unità")
    status: StudyStatus = "da-imparare"
    status_at: Optional[datetime] = None
    last_read_at: Optional[datetime] = None


class StudyLesson(BaseModel):
    suggestions: bool = False
    id: int
    ready: bool = Field(description="False se la lezione non ha ancora una rielaborazione valida (nessuna unità)")
    has_audio: bool
    units: List[StudyUnit]


class RecallUnitSelection(BaseModel):
    unit_ids: Optional[List[str]] = Field(None, description="Unità selezionate; null torna alla selezione predefinita")


class RecallAnswerRecord(BaseModel):
    attempt_id: Optional[str] = None
    outcome: Optional[Literal["corretta", "parziale", "sbagliata"]] = None
    question_id: str
    answer_text: str
    is_voice: bool = False
    evaluation: Optional[str] = None
    vote: Optional[str] = Field(None, description="up | down | lightning")
    vote_reasons: List[str] = Field(default_factory=list)
    vote_comment: Optional[str] = None
    dont_know: bool = False
    answered_at: str
    correttezza: Optional[int] = None
    completezza: Optional[int] = None
    attinenza: Optional[int] = None
    domanda_followup: Optional[str] = None
    parte_mancante: Optional[str] = None
    followup_question: Optional[str] = None
    followup_answer: Optional[str] = None
    followup_evaluation: Optional[str] = None
    followup_is_voice: bool = False
    followup_correttezza: Optional[int] = None
    followup_completezza: Optional[int] = None
    followup_attinenza: Optional[int] = None
    rounds: List[RecallRoundRecord] = Field(default_factory=list)
    points_covered: List[int] = Field(default_factory=list)
    points_unknown: List[int] = Field(default_factory=list)
    points_opened_before_answer: bool = False
    grade: Optional[int] = None


class RecallHistory(BaseModel):
    questions: List[RecallQuestion]
    answers: List[RecallAnswerRecord]


class RecallGenerate(BaseModel):
    qtype: Optional[Union[QuestionType, Literal["consigliato"]]] = Field(None, description="Vuoto: rigenera il pool di tutti i tipi dalle unità selezionate (aggiunge domande, non ne toglie)")
    count: Optional[int] = Field(None, ge=1, le=50)
    unit_ids: Optional[List[str]] = Field(None, max_length=200, description="Solo queste unità (Domande su questa parte): "
                                          "quiz, mirate, casi ed esercizi, anche se l'unità non è fra quelle selezionate per il recall")
    instructions: Optional[str] = Field(None, max_length=2000, description="Istruzioni aggiuntive per la generazione")
    selection: Optional[str] = Field(None, max_length=10000, description="Testo selezionato dall'utente nell'editor o nelle unità")
    whole_set: bool = Field(False, description="Con unit_ids, l'insieme è un tutto (sessione di studio): una sola vasta "
                            "su tutte le unità (fino a 8) e i tipi personalizzati scartano le domande su unità fuori dall'insieme")
    mock: bool = False


class RecallAnswer(BaseModel):
    question_id: str
    dont_know: bool = False
    choice: Optional[int] = Field(None, description="Quiz: indice dell'opzione (0-3)")
    answer: Optional[str] = Field(None, description="Mirata/vasta: risposta scritta (valutata da un job)")
    mock: bool = False
    is_followup: bool = False
    skip_followup: bool = False
    round: Optional[int] = Field(None, ge=1, le=3, description="Giro per domanda vasta con punti (1..3)")


class QuizResult(BaseModel):
    question: RecallQuestion
    correct: bool


class RecallVote(BaseModel):
    question_id: str
    vote: Literal["up", "down", "lightning"]
    reasons: List[Literal['sbagliata', 'ambigua', 'troppi_indizi', 'troppo_facile', 'fuori_tema', 'gia_vista']] = Field(default_factory=list, max_length=6)
    comment: Optional[str] = Field(None, max_length=10000)


class RecallRegenerate(BaseModel):
    question_id: str
    comment: str = Field(min_length=1, max_length=10000)
    mock: bool = False

    @field_validator('comment')
    @classmethod
    def nonempty_comment(cls, value):
        if not value.strip():
            raise ValueError('Scrivi un commento.')
        return value.strip()


class RecallSkip(BaseModel):
    question_id: str


class RecallTranscribeResponse(BaseModel):
    text: str


class RecallQuestionEdit(BaseModel):
    """Domanda corretta a mano: valgono le stesse regole della generazione."""
    question_text: str = Field(min_length=1, max_length=2000)
    options: Optional[List[str]] = Field(None, max_length=4, description="Solo quiz: quattro alternative")
    correct_index: Optional[int] = Field(None, ge=0, le=3, description="Solo quiz")
    explanation: Optional[str] = Field(None, max_length=10000,
                                       description="Commento dell'IA: tipi con soluzione pregenerata")
    punti: Optional[List[str]] = Field(None, description="Solo vasta: 3-7 argomenti da toccare")


class RecallQuestionStatusIn(BaseModel):
    status: Literal["pending", "asked"] = Field(description="pending: da porre; asked: posta")


class RecallQuestionBatchStatusIn(BaseModel):
    question_ids: List[str] = Field(min_length=1, max_length=2000)
    status: Literal["pending", "asked"] = Field(description="pending: da porre; asked: posta")


class RecallQuestionStatusBatchOut(BaseModel):
    updated: int = Field(description="Domande il cui stato è cambiato")


class RecallRestore(BaseModel):
    scope: Literal["asked", "wrong"] = Field(
        description="asked: tutte quelle già poste; wrong: solo quelle con esito sbagliata")


class RecallRestored(BaseModel):
    restored: int = Field(description="Domande rimesse fra quelle da porre")


class RecallRestorable(BaseModel):
    asked: int = Field(description="Domande già poste")
    wrong: int = Field(description="Domande già poste con esito sbagliata")


class RecallSummary(BaseModel):
    questions: int = Field(description="Domande poste nella sessione")
    answered: int = Field(description="Risposte date")
    quiz_answered: int = Field(description="Quiz a cui si è risposto")
    correct: int = Field(description="Quiz con la risposta giusta")


class RecallSessionInfo(BaseModel):
    id: int
    lesson_id: Optional[int] = None
    lesson_title: str = ""
    subject: Optional[str] = Field(None, description="Materia, per una sessione su tutte le sue lezioni")
    channel: Literal["web", "telegram"]
    state: Literal["active", "ended", "interrupted"]
    qtype: Optional[str] = None
    started_at: str
    ended_at: Optional[str] = None
    ended_by: Optional[str] = Field(None, description="web | telegram | app")
    questions: int = Field(0, description="Domande chieste finora dalla web app")
    summary: Optional[RecallSummary] = Field(None, description="Riepilogo salvato alla chiusura")


class RecallSessionState(BaseModel):
    web: Optional[RecallSessionInfo] = Field(None, description="Sessione in corso nella web app")
    last: Optional[RecallSessionInfo] = Field(None, description="Ultima sessione web chiusa, con il riepilogo")


class DailyReviewItem(BaseModel):
    lesson_id: int
    lesson_title: str
    materia: str
    question_id: str
    question_text: str
    answered_on: date
    outcome: RecallOutcome
    interval_days: int
    due_on: date
    postponed: bool


class DailyReview(BaseModel):
    enabled: bool
    items: List[DailyReviewItem]


class DailyQuestionMatch(BaseModel):
    lesson_id: int
    question_id: str
    question_text: str
    type: str = Field(description="quiz, mirata, vasta o l'id del tipo personalizzato")
    unit_ids: List[str]
    due: bool = Field(description="In scadenza oggi (rinvii compresi)")
    due_on: Optional[date] = Field(None, description="Giorno della scadenza, solo se in scadenza")
    seen: bool = Field(description="Già posta: false se è ancora fra quelle da porre")
    open: bool = Field(description="Mostrata e ancora senza risposta: il ripasso la riprende per prima")
    outcome: Optional[Literal["corretta", "sbagliata"]] = Field(
        None, description="Esito dell'ultima risposta con la soglia delle Impostazioni")
    answers: int = Field(0, description="Quante risposte ha")
    answered_on: Optional[date] = Field(None, description="Giorno dell'ultima risposta")
    options: Optional[List[str]] = Field(None, description="Alternative del quiz, solo con texts=true")
    responses: Optional[List[str]] = Field(None, description="Le tue risposte, dall'ultima, solo con texts=true")
    excluded: bool = Field(description="Su un'unità ignorata nello Studio o tolta dalle unità per le domande")


class SharedReview(BaseModel):
    rev: int = Field(description="Cresce a ogni salvataggio; 0: nessun ripasso salvato")
    client: str = Field(description="La pagina che l'ha salvato")
    age_seconds: float
    review: Optional[Dict[str, Any]] = Field(None, description="Domande rimaste, filtri e posto: li decide la web app")
    accepted: bool = Field(True, description="false: un'altra pagina era più avanti, qui c'è la sua versione")


class SharedReviewSave(BaseModel):
    client: str = Field(min_length=1, max_length=64)
    base: int = Field(ge=0, description="La versione da cui parte la pagina")
    review: Optional[Dict[str, Any]] = Field(None, description="null: ripasso chiuso")


class DailyQuestionSearch(BaseModel):
    enabled: bool = Field(description="Ripasso giornaliero acceso: da spento nessuna domanda è in scadenza")
    done_today: int = Field(0, description="Domande in scadenza a cui si è già risposto oggi, in tutte le lezioni")
    items: List[DailyQuestionMatch] = Field(description="Prima quelle in scadenza")


class ClassificationStatus(BaseModel):
    state: Literal["done", "partial", "stale", "never", "running", "disabled", "unavailable"] = Field(
        description="done: tutte le unità classificate; partial: solo alcune; stale: da rieseguire (testo o configurazione "
                    "cambiati); never: mai eseguito; running: classificazione in coda o in corso; disabled: classificatore "
                    "spento; unavailable: lezione senza bozza")
    classified: int = 0
    total: int = 0


class LessonRecallStats(BaseModel):
    lesson_id: int
    ready: bool = Field(description="Rielaborazione valida: la lezione può fare recall")
    questions: Dict[str, Dict[str, int]] = Field(description="tipo -> stato -> numero")
    answers: int
    classification: Optional[ClassificationStatus] = Field(None, description="Classificatore sulla lezione (null se non pronta)")


class SubjectRecall(BaseModel):
    materia: str = Field(description="Vuota per le lezioni senza materia; GIORNO:<data> per una sessione del giorno in corso, LEZIONI:<id>,<id> per una selezione")
    lessons: List[LessonRecallStats]
    session: Optional[RecallSessionInfo] = Field(None, description="Sessione per materia in corso nella web app")


class SubjectRecallState(SubjectRecall):
    last: Optional[RecallSessionInfo] = Field(None, description="Ultima sessione per materia chiusa, con il riepilogo")


class SubjectQuestion(BaseModel):
    lesson_id: int
    lesson_title: Optional[str] = None
    question: RecallQuestion


class SubjectGenerateAccepted(BaseModel):
    jobs: List[JobAccepted] = Field(description="Un job recall_generate per ogni lezione pronta senza domande")


class SectionLabelRow(BaseModel):
    section_id: str
    title: str
    unit_ids: List[str]
    fresh: bool = Field(description="Classificata sul testo attuale")
    labels: Dict[str, str] = Field(default_factory=dict)
    overrides: Dict[str, Optional[str]] = Field(default_factory=dict)
    error: Optional[str] = None


class SectionLabels(BaseModel):
    mode: Literal["active", "mock", "disabled"]
    sections: List[SectionLabelRow]
    options: Dict[str, List[str]]


class SectionLabelOverride(BaseModel):
    kind: str = Field(min_length=1)
    value: Optional[str] = Field(None, description="Nuovo valore; null torna a quello del classificatore")


class ReviewUnit(BaseModel):
    unit_id: str
    title: str
    state: Literal["ok", "issues", "changed", "never", "excluded", "failed"]
    reviewed_at: Optional[str] = None
    model: Optional[str] = None
    issues_total: int = 0
    issues_pending: int = 0


class ClassifierUnit(BaseModel):
    id: str
    title: str
    section_id: str


class ClassifierCell(BaseModel):
    unit_id: Optional[str] = None
    section_id: Optional[str] = None
    value: Optional[str] = None
    source: Literal["classifier", "manual"] = "classifier"
    state: Literal["fresh", "stale", "missing", "error", "skipped"]
    confidence: Optional[float] = None
    options: List[str] = Field(default_factory=list)


class ClassifierJobView(BaseModel):
    nome: Optional[str] = None
    icona: Optional[str] = None
    mode: Literal["off", "manual", "observe", "pipeline"]
    state: Literal["done", "partial", "stale", "never", "off"]
    last_run_at: Optional[str] = None
    errors: int = 0
    cells: List[ClassifierCell]


class ClassifierOverview(BaseModel):
    units: List[ClassifierUnit]
    jobs: Dict[str, ClassifierJobView]
    pending: int = 0


class ClassifierCorrection(BaseModel):
    value: Optional[str] = None


class ClassifierRun(BaseModel):
    force: bool = False
    unit_ids: Optional[List[str]] = None


class RecallTypeInfo(BaseModel):
    id: str
    nome: str
    icona: str
    custom: bool = False
    available: bool = True


class StudyNoteCreate(BaseModel):
    unit_id: str = Field(min_length=1, max_length=64)
    kind: Literal["verifica", "chiedi"]
    anchor: Anchor
    request: str = ""
    mock: bool = False


class StudyNoteView(BaseModel):
    precedente: bool = Field(False, json_schema_extra=lambda schema: schema.pop("default", None))
    id: int
    lesson_id: int
    unit_id: str
    kind: Literal["verifica", "chiedi", "chat"]
    anchor: Dict[str, Any]
    unit_fingerprint: str
    request: str
    response: Dict[str, Any]
    spiegazione_html: str = Field('', description="Spiegazione Markdown resa con il renderer sicuro di RT; HTML grezzo escapato")
    correzione_html: str = Field('', description="Correzione Markdown resa con il renderer sicuro di RT; HTML grezzo escapato")
    model: Optional[str] = None
    cost: Optional[float] = None
    created_at: Optional[str] = None
    applied_decision_id: Optional[int] = None
    issue_id: Optional[str] = None
    anchor_state: Literal["trovata", "cambiata", "non_ritrovata"]
    current_quote: Optional[str] = None


class StudyNoteApplyResponse(BaseModel):
    ok: bool = True
    applied_decision_id: int
    issue_id: str
    note: StudyNoteView


class StudyChatMessageView(BaseModel):
    id: int
    lesson_id: int
    role: Literal["user", "assistant"]
    content: str
    content_html: str = Field("", description="Markdown reso con il renderer sicuro di RT; HTML grezzo escapato")
    images: List[str] = Field(default_factory=list)
    image_urls: List[str] = Field(default_factory=list)
    unit_id: str
    model: Optional[str] = None
    cost: Optional[float] = None
    error: Optional[str] = None
    saved_note_id: Optional[int] = None
    created_at: Optional[str] = None
    selection: str = Field("", description="Testo selezionato nella lezione e mandato con il messaggio (solo utente)")


class StudyChatSendResponse(BaseModel):
    user_message: StudyChatMessageView
    assistant_message: StudyChatMessageView


class StudyChatSaveResponse(BaseModel):
    message: StudyChatMessageView
    note: StudyNoteView


class StudyChatTranscribeResponse(BaseModel):
    text: str


# ---------------------------------------------------------------------------
# Calendario (4.2.5 CA1)
# ---------------------------------------------------------------------------
from rt.services.calendar_models import (  # noqa: F401
    CalendarPeriodStart, CalendarMissingLessons, CalendarMissingSubject,
    CalendarYearWeek, CalendarPasteRequest, CalendarPasteResult, CalendarSchedule,
    CalendarImportRequest, CalendarImportResult,
    CalendarTemplateEntryCreate,
    CalendarTemplateEntryView,
    CalendarOverrideCreate,
    CalendarOverrideView,
    CalendarDayStateSet,
    CalendarDayStateView,
    CalendarEntryStateSet,
    CalendarEntryStateView,
    CalendarLinkLessonRequest,
    CalendarLessonSummary,
    CalendarEventView,
    CalendarDayView,
    CalendarToRecoverItem,
    CalendarWeekSummary,
    CalendarWeekView,
    CalendarDayImportHour,
    CalendarDayImportView,
)



class BatchPipelineRequest(BaseModel):
    lesson_ids: List[int] = Field(min_length=1, max_length=200)
    mode: Literal["run", "force", "reingest"] = "run"
    with_review: bool = False


class StudySummaryRequest(BaseModel):
    lesson_ids: List[int] = Field(min_length=1, max_length=500)


class StudySummaryDay(BaseModel):
    date: str
    units: int = Field(description="Unità diventate apprese quel giorno (fra quelle apprese oggi)")
    answers: int = Field(description="Risposte date ai ripassi quel giorno")


class StudySummaryWeek(BaseModel):
    date: str = Field(description="Fine della settimana")
    learned: int = Field(description="Unità apprese a quella data")


class StudyForecast(BaseModel):
    status: Literal["ok", "few_data", "far", "done"] = Field(
        description="ok: stima; few_data: dati insufficienti; far: oltre due anni; done: niente da studiare")
    remaining: int = 0
    per_week: Optional[float] = Field(None, description="Unità apprese a settimana (ritmo di calendario)")
    active_days_per_week: Optional[float] = None
    eta: Optional[str] = None
    eta_min: Optional[str] = None
    eta_max: Optional[str] = None


class StudyRecallTotals(BaseModel):
    answers: int
    answered_questions: int
    correct: int
    wrong: int


class StudyWrongQuestion(BaseModel):
    lesson_id: int
    question_id: str
    unit_id: str
    unit_title: str
    lesson_title: str
    question_text: str
    answered_at: Optional[str] = None


class StudyNextUnit(BaseModel):
    lesson_id: int
    unit_id: str
    unit_title: str
    lesson_title: str


class StudyTimeTotals(BaseModel):
    seconds: int = Field(0, description="Tempo di studio misurato davvero (attivo), in secondi")
    lessons: int = Field(0, description="Lezioni con almeno un po' di tempo misurato")
    units: int = Field(0, description="Unità con almeno un po' di tempo misurato")


class StudyGlobalTimes(StudyTimeTotals):
    wpm: Optional[float] = Field(None, description="Il tuo ritmo: mediana delle unità valide di tutte le lezioni")
    samples: int = 0


class StudySummary(BaseModel):
    time: StudyTimeTotals = Field(default_factory=StudyTimeTotals)
    days: List[StudySummaryDay]
    heatmap_start: str
    today: str
    active_days: int
    streak: int
    weekly: List[StudySummaryWeek]
    forecast: StudyForecast
    recall: StudyRecallTotals
    wrong: List[StudyWrongQuestion]
    next_unit: Optional[StudyNextUnit] = None


class WrongRestoreRequest(BaseModel):
    lesson_ids: List[int] = Field(min_length=1, max_length=500)
    keys: Optional[List[str]] = Field(None, max_length=2000, description="Solo queste domande, come <id lezione>:<id domanda>")


class WrongRestoreResult(BaseModel):
    keys: List[str]


class BatchPipelineQueued(BaseModel):
    lesson_id: int
    job_id: str


class BatchPipelineSkipped(BaseModel):
    lesson_id: int
    motivo: Literal["Lezione in lavorazione", "Ripartenza da capo non disponibile", "Lezione non trovata"]


class BatchPipelineResult(BaseModel):
    queued: List[BatchPipelineQueued]
    skipped: List[BatchPipelineSkipped]


class DebugLogOut(BaseModel):
    testo: str
    bytes: int = Field(ge=0)
    troncato: bool = False
