import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  HelpCircle,
  MessageSquare,
  Trash2,
} from 'lucide-react'
import { useStudyNotes, useApplyStudyNote, useDeleteStudyNote, type StudyNote } from '@/api/studyNotes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { ConfirmDialog } from '@/components/ui/dialog'
import { formatDateTime } from '@/lib/format'
import { renderDelimitedMath } from '@/lib/math'
import { citedUnit, linkUnitCitations } from '@/lib/unitCitations'
import { useLessonDocument } from '@/api/hooks'
import { MathText } from '@/components/MathText'

import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'

export interface StudyNotesPanelProps {
  lessonId: number
  selectedNoteId?: number | null
  onSelectNote?: (noteId: number | null) => void
  onGotoUnit?: (unitId: string) => void
}

const VERDICT_INFO: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  corretto: { label: 'Corretto', tone: 'success' },
  impreciso: { label: 'Impreciso', tone: 'warning' },
  errato: { label: 'Errato', tone: 'danger' },
  non_verificabile: { label: 'Non verificabile', tone: 'neutral' },
}

export function StudyNotesPanel({
  lessonId,
  selectedNoteId,
  onSelectNote,
  onGotoUnit,
}: StudyNotesPanelProps) {
  const { data: notes = [], isLoading } = useStudyNotes(lessonId)
  // Unità della lezione per le citazioni «[2.1]» delle risposte della chat salvate.
  const lessonDocument = useLessonDocument(lessonId)
  const unitIds = useMemo(() => {
    const sections = lessonDocument.data?.sections
    return sections ? new Set(sections.map((section) => section.unit_id).filter(Boolean) as string[]) : null
  }, [lessonDocument.data])
  const applyMutation = useApplyStudyNote(lessonId)
  const deleteMutation = useDeleteStudyNote(lessonId)

  const [internalNoteId, setInternalNoteId] = useState<number | null>(null)
  const activeNoteId = selectedNoteId !== undefined ? selectedNoteId : internalNoteId
  const [copied, setCopied] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)

  const selectNote = (id: number | null) => {
    setInternalNoteId(id)
    onSelectNote?.(id)
  }

  const activeNote = notes.find((n) => n.id === activeNoteId) ?? null

  const handleCopy = (text: string) => {
    if (!text) return
    void navigator.clipboard?.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleGoto = (unitId: string) => {
    if (onGotoUnit) {
      onGotoUnit(unitId)
    } else {
      window.dispatchEvent(new CustomEvent(EDITOR_SCROLL_EVENT, { detail: { unitId } }))
    }
  }

  // Vista 1: Dettaglio di una singola voce
  if (activeNote) {
    const isVerifica = activeNote.kind === 'verifica'
    const isChat = activeNote.kind === 'chat'
    const resp = activeNote.response as { esito?: string; spiegazione?: string; text?: string; correzione?: string; sources?: Array<{ title?: string; url?: string }> } | undefined
    const anchorObj = activeNote.anchor as { quote?: string } | undefined
    const quote = String(anchorObj?.quote || activeNote.current_quote || '')
    const answerText = resp?.spiegazione || resp?.text || ''
    const verdict = resp?.esito
    const fix = resp?.correzione
    const isApplied = !!activeNote.applied_decision_id
    const canApply = isVerifica && !!fix && activeNote.anchor_state === 'trovata' && !isApplied

    return (
      <div className="flex flex-col gap-3 text-body" data-testid="study-notes-detail">
        <div className="flex items-center justify-between border-b border-border/60 pb-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 px-2 text-meta text-muted-foreground hover:text-foreground"
            onClick={() => selectNote(null)}
            data-testid="study-notes-back"
          >
            <ArrowLeft className="size-4" aria-hidden />
            Torna alla lista
          </Button>
          <span className="text-meta font-medium text-foreground flex items-center gap-1.5">
            <span>
              {isVerifica ? 'Verifica' : isChat ? 'Chat' : 'Chiedi'}
              {activeNote.unit_id ? ` · unità ${activeNote.unit_id}` : ''}
            </span>
            {activeNote.precedente && (
              <Tooltip content="Precedente all'ultima aggiunta di fonti">
                {(trigger) => (
                  <span
                    {...trigger}
                    className="inline-flex shrink-0 items-center text-muted-foreground"
                    data-testid="note-precedente-icon"
                  >
                    <Clock className="size-3.5" aria-hidden />
                  </span>
                )}
              </Tooltip>
            )}
          </span>
        </div>

        {!isChat && activeNote.anchor_state === 'cambiata' && (
          <div className="flex items-start gap-2 rounded-md bg-warning/10 p-2.5 text-meta text-warning">
            <AlertCircle className="size-4 shrink-0 mt-0.5" aria-hidden />
            <span>
              Il testo è cambiato dopo la {isVerifica ? 'verifica' : 'domanda'}. Adesso: “{activeNote.current_quote}”
            </span>
          </div>
        )}

        {!isChat && activeNote.anchor_state === 'non_ritrovata' && (
          <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-2.5 text-meta text-destructive">
            <AlertCircle className="size-4 shrink-0 mt-0.5" aria-hidden />
            <span>Passaggio non ritrovato. L'ultima volta era nell'unità {activeNote.unit_id}.</span>
          </div>
        )}

        {(!isChat || quote) && (
          <div>
            <span className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Testo di partenza</span>
            <div className="mt-1 min-w-0 rounded-md border border-border/60 bg-muted/30 p-2.5 italic text-foreground [overflow-wrap:anywhere]" data-testid="detail-quote">
              <MathText text={quote} />
            </div>
          </div>
        )}

        {activeNote.request && (
          <div>
            <span className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">
              {isChat ? 'Domanda' : 'Richiesta'}
            </span>
            <div className="mt-1 text-meta text-foreground [overflow-wrap:anywhere]" data-testid="detail-request">
              <MathText text={activeNote.request} />
            </div>
          </div>
        )}

        {verdict && VERDICT_INFO[verdict] && (
          <div>
            <Badge tone={VERDICT_INFO[verdict].tone} data-testid="detail-verdict">
              {VERDICT_INFO[verdict].label}
            </Badge>
          </div>
        )}

        <div>
          <span className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Risposta</span>
          <NoteHtml html={activeNote.spiegazione_html} text={answerText} className="rt-document rt-reading rt-chat-md mt-1 text-body leading-relaxed text-foreground [overflow-wrap:anywhere]" testId="detail-answer" units={unitIds} onOpenUnit={handleGoto} />
        </div>

        {fix && (
          <div className={`rounded-lg border p-3 ${isApplied ? 'border-ok/40 bg-ok/5' : 'border-border bg-muted/30'}`} data-testid="detail-fix">
            <div className="mb-1.5 flex items-center justify-between text-meta font-medium">
              <span className={isApplied ? 'text-ok' : 'text-foreground'}>
                {isApplied ? 'Correzione applicata' : 'Correzione proposta'}
                {!isApplied && activeNote.anchor_state !== 'trovata' && ' · non applicabile'}
              </span>
              {!isApplied && (
                <Tooltip content="Applica la correzione al testo (come ✓ nella Verifica)">
                  {(trigger) => (
                    <Button
                      {...trigger}
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2.5 text-ok hover:text-ok"
                      disabled={!canApply || applyMutation.isPending}
                      onClick={() => void applyMutation.mutate(activeNote.id)}
                      data-testid="detail-apply"
                    >
                      <Check className="size-3.5" aria-hidden /> Applica
                    </Button>
                  )}
                </Tooltip>
              )}
            </div>
            <NoteHtml html={activeNote.correzione_html} text={fix} className="rt-document min-w-0 text-body text-foreground [overflow-wrap:anywhere]" />
          </div>
        )}

        {resp?.sources && resp.sources.length > 0 && (
          <div data-testid="detail-sources">
            <span className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Fonti</span>
            <div className="mt-1 flex flex-col gap-1.5">
              {resp.sources.map((src: { title?: string; url?: string }, idx: number) => (
                <a
                  key={idx}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-meta text-primary hover:underline break-all"
                >
                  <ExternalLink className="size-3 shrink-0" aria-hidden />
                  <span className="min-w-0">{src.title || src.url}</span>
                </a>
              ))}
            </div>
          </div>
        )}

        <div className="min-w-0 text-meta text-muted-foreground [overflow-wrap:anywhere]">
          {activeNote.created_at ? formatDateTime(activeNote.created_at) : ''}
          {activeNote.cost ? ` · $${activeNote.cost.toFixed(3)}` : ''}
          {activeNote.model ? ` · ${activeNote.model}` : ''}
        </div>

        <div className="flex items-center justify-between border-t border-border/60 pt-3">
          <div className="flex items-center gap-1.5">
            <Tooltip content={`Vai all'unità ${activeNote.unit_id}`}>
              {(trigger) => (
                <Button
                  {...trigger}
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-meta"
                  onClick={() => handleGoto(activeNote.unit_id)}
                  data-testid="detail-goto"
                >
                  <ExternalLink className="size-3.5" aria-hidden /> Vai all'unità
                </Button>
              )}
            </Tooltip>
            <Tooltip content="Copia la risposta">
              {(trigger) => (
                <IconButton
                  {...trigger}
                  label="Copia la risposta"
                  icon={Copy}
                  onClick={() => handleCopy(answerText)}
                  data-testid="detail-copy"
                />
              )}
            </Tooltip>
            {copied && <span className="text-meta text-ok">Copiata!</span>}
          </div>
          <IconButton
            label="Elimina la voce"
            icon={Trash2}
            className="text-danger hover:text-danger"
            onClick={() => setConfirmDeleteId(activeNote.id)}
            data-testid="detail-delete"
          />
        </div>

        <ConfirmDialog
          open={confirmDeleteId === activeNote.id}
          title="Eliminare questa voce?"
          confirmLabel="Elimina"
          confirmDisabled={deleteMutation.isPending}
          onCancel={() => setConfirmDeleteId(null)}
          onConfirm={() => {
            deleteMutation.mutate(activeNote.id, {
              onSuccess: () => {
                setConfirmDeleteId(null)
                selectNote(null)
              },
            })
          }}
        >
          <p>La voce verrà eliminata dall'elenco. Eventuali correzioni già applicate restano nel testo.</p>
        </ConfirmDialog>
      </div>
    )
  }

  // Vista 2: Elenco delle voci raggruppate per unità
  // Una sola lista: verifiche e domande di prima e risposte salvate dalla chat.
  const filteredNotes = notes

  // Raggruppamento per unit_id
  const notesByUnit: Record<string, StudyNote[]> = {}
  for (const n of filteredNotes) {
    if (!notesByUnit[n.unit_id]) notesByUnit[n.unit_id] = []
    notesByUnit[n.unit_id].push(n)
  }
  const unitKeys = Object.keys(notesByUnit).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

  return (
    <div className="flex flex-col gap-3 text-body" data-testid="study-notes-panel">
      {isLoading && <p className="text-meta text-muted-foreground">Caricamento voci…</p>}

      {!isLoading && filteredNotes.length === 0 && (
        <p className="py-6 text-center text-meta text-muted-foreground" data-testid="empty-notes-message">
          Nessun messaggio salvato. Nella chat dello Studio (C) salva una risposta con l'icona del segnalibro.
        </p>
      )}

      {!isLoading && (
        <div className="flex flex-col gap-4">
          {unitKeys.map((unitId) => {
            const list = notesByUnit[unitId]
            return (
              <div key={unitId} className="flex flex-col gap-1.5" data-testid={`notes-unit-${unitId}`}>
                <div className="flex items-center justify-between text-meta font-semibold text-foreground">
                  <span>{unitId ? `Unità ${unitId}` : 'Lezione'}</span>
                  <span className="text-muted-foreground">{list.length}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {list.map((note) => {
                    const isVerifica = note.kind === 'verifica'
                    const isChat = note.kind === 'chat'
                    const resp = note.response as { esito?: string; spiegazione?: string; correzione?: string } | undefined
                    const anchorObj = note.anchor as { quote?: string } | undefined
                    const quote = String(note.current_quote || anchorObj?.quote || '')
                    const title = isChat ? (note.request || 'Domanda in chat') : quote
                    const verdict = resp?.esito
                    const isApplied = !!note.applied_decision_id

                    return (
                      <button
                        key={note.id}
                        type="button"
                        className="group flex flex-col gap-1 rounded-lg border border-border/70 bg-card p-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => selectNote(note.id)}
                        data-testid={`note-item-${note.id}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isVerifica ? (
                              <CheckCircle2 className="size-3.5 shrink-0 text-[#155f52]" aria-hidden />
                            ) : isChat ? (
                              <MessageSquare className="size-3.5 shrink-0 text-[#155f52] dark:text-[#7fd3bf]" aria-hidden />
                            ) : (
                              <HelpCircle className="size-3.5 shrink-0 text-[#c7761a]" aria-hidden />
                            )}
                            <span className="truncate text-meta font-medium text-foreground">
                              <MathText text={title} />
                            </span>
                            {note.precedente && (
                              <Tooltip content="Precedente all'ultima aggiunta di fonti">
                                {(trigger) => (
                                  <span
                                    {...trigger}
                                    className="inline-flex shrink-0 items-center text-muted-foreground"
                                    data-testid="note-precedente-icon"
                                  >
                                    <Clock className="size-3.5" aria-hidden />
                                  </span>
                                )}
                              </Tooltip>
                            )}
                          </div>
                          {isApplied ? (
                            <Badge tone="success" className="shrink-0 text-[11px]">
                              Applicata
                            </Badge>
                          ) : verdict && VERDICT_INFO[verdict] ? (
                            <Badge tone={VERDICT_INFO[verdict].tone} className="shrink-0 text-[11px]">
                              {VERDICT_INFO[verdict].label}
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1 text-[12px] text-muted-foreground">
                          {note.created_at ? <span>{formatDateTime(note.created_at)}</span> : null}
                          {isChat ? (
                            <span>· dalla chat</span>
                          ) : (
                            note.request && <span>· con richiesta</span>
                          )}
                          {!isChat && note.anchor_state === 'cambiata' && (
                            <span className="text-warning font-medium">· testo cambiato</span>
                          )}
                          {!isChat && note.anchor_state === 'non_ritrovata' && (
                            <span className="text-destructive font-medium">· passaggio non ritrovato</span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Risposta e correzione come nel popup dello Studio: Markdown reso dall'API e formule disegnate. */
function NoteHtml({ html, text, className, testId, units, onOpenUnit }: {
  html?: string | null; text?: string; className: string; testId?: string
  units?: ReadonlySet<string> | null
  onOpenUnit?: (unitId: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let alive = true
    void renderDelimitedMath(root).finally(() => { if (alive && units !== undefined) linkUnitCitations(root, units) })
    return () => { alive = false }
  }, [html, text, units])
  if (!html) {
    return <div ref={ref} className={`${className} whitespace-pre-wrap`} data-testid={testId}>{text}</div>
  }
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const unitId = citedUnit(event.target)
    if (unitId && onOpenUnit) onOpenUnit(unitId)
  }
  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- i pulsanti delle citazioni dentro sono focalizzabili
  return <div ref={ref} className={className} data-testid={testId} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
