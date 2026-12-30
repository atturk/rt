import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'

import { useCalendarDay, type CalendarEventView } from '@/api/calendar'
import { ApiError, errorMessage } from '@/api/client'
import { invalidateAfterJob, sendLesson } from '@/api/jobs'
import { useSettings } from '@/api/settings'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { Select } from '@/components/ui/select'
import { fileIdentity } from '@/lib/fileIdentity'
import { AUDIO_EXTENSIONS, formatBytes } from '@/lib/jobs'
import { moveItem } from '@/lib/order'
import { cancelUpload, enqueueUpload } from '@/lib/uploadQueue'
import { formatEventDate } from './calendarUtils'
import { eventUnavailable, groupRecordings, lessonFromAssignment, partsKey, planAssignments, recordingProblem, type Recording } from './recordingAssignments'

type Mode = 'parts' | 'different'
type Outcome = { event?: CalendarEventView; recordings: Recording[] } & (
  | { status: 'queued'; jobId: string }
  | { status: 'rejected' | 'unknown'; reason: string }
)

const eventLabel = (event: CalendarEventView) =>
  `${event.start_time}–${event.end_time} · ${event.materia}${event.docente ? ` · ${event.docente}` : ''}`

export function PrepareLessonsDialog({ date, onClose }: { date: string; onClose: () => void }) {
  const calendar = useCalendarDay(date)
  const settings = useSettings()
  const client = useQueryClient()
  const picker = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const selectId = useId()
  const [mode, setMode] = useState<Mode | null>(null)
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [sameEvent, setSameEvent] = useState('')
  const [confirmed, setConfirmed] = useState(new Set<string>())
  const [step, setStep] = useState<'assign' | 'review' | 'result'>('assign')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [completed, setCompleted] = useState<Outcome[]>([])
  const [rejected, setRejected] = useState<Outcome[]>([])
  const events = calendar.data?.hours ?? []
  const reserved = completed.flatMap(item => item.event ? [item.event] : [])
  const assigned = mode === 'parts' ? recordings.map(recording => ({ ...recording, eventKey: sameEvent })) : recordings
  const groups = groupRecordings(assigned)
  const confirmedParts = mode === 'parts' ? new Set([partsKey(assigned)]) : confirmed
  const plan = planAssignments(assigned, events, confirmedParts, reserved)
  const enrichment = settings.data?.preferences?.modalita_arricchimento === 'automatica'

  useEffect(() => {
    heading.current?.focus()
  }, [step])

  async function submit() {
    if (sending || step !== 'review' || !plan.ready.length) return
    setSending(true)
    setProblem(null)
    try {
      const { data } = await calendar.refetch({ throwOnError: true })
      const refreshed = planAssignments(assigned, data?.hours ?? [], confirmedParts, reserved)
      const changed = refreshed.ready.length !== plan.ready.length || refreshed.ready.some(({ event }, index) => {
        const reviewed = plan.ready[index].event
        return reviewed.key !== event.key || eventLabel(reviewed) !== eventLabel(event)
      })
      if (changed) {
        setProblem('Il calendario è cambiato. Controlla il riepilogo prima di accodare.')
        return
      }

      const results = await Promise.all(plan.ready.map(async (assignment): Promise<Outcome> => {
        const input = lessonFromAssignment(assignment, enrichment)
        const { id, done } = enqueueUpload(eventLabel(assignment.event), input.files,
          (progress, signal) => sendLesson(input, progress, signal))
        try {
          const { job_id } = await done
          return { ...assignment, status: 'queued', jobId: job_id }
        } catch (error) {
          cancelUpload(id)
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
            return { ...assignment, status: 'rejected', reason: errorMessage(error) }
          }
          return { ...assignment, status: 'unknown', reason: 'Invio da verificare. Cerca la lezione in Lavorazioni prima di riprovare.' }
        }
      }))
      const finalized = results.filter(result => result.status !== 'rejected')
      const sentIds = new Set(finalized.flatMap(item => item.recordings.map(({ id }) => id)))
      setRecordings(current => current.filter(({ id }) => !sentIds.has(id)))
      setCompleted(current => [...current, ...finalized])
      setRejected([
        ...plan.excluded.map(item => ({ ...item, status: 'rejected' } as const)),
        ...results.filter(item => item.status === 'rejected'),
      ])
      invalidateAfterJob(client)
      setStep('result')
    } catch (error) {
      setProblem(`Errore nel controllo del calendario. ${errorMessage(error)}`)
    } finally {
      setSending(false)
    }
  }

  function chooseStep(next: typeof step) {
    setProblem(null)
    setStep(next)
  }

  function eventSelect(id: string, label: string, value: string, onChange: (value: string) => void) {
    return (
      <div className="grid min-w-0 gap-1 text-meta text-muted-foreground">
        <label htmlFor={id} className="wrap-anywhere">{label}</label>
        <Select id={id} className="h-(--control-size) min-w-0 truncate text-foreground" value={value} onChange={event => onChange(event.target.value)}>
          <option value="">Scegli un’ora</option>
          {value && !events.some(event => event.key === value) && <option value={value} disabled>Ora rimossa</option>}
          {events.map(event => {
            const unavailable = eventUnavailable(event) ?? (reserved.some(item => item.key === event.key) ? 'Invio già registrato nel riepilogo' : null)
            return <option key={event.key} value={event.key} disabled={!!unavailable}>
              {eventLabel(event)}{unavailable ? ` · ${unavailable}` : ''}
            </option>
          })}
        </Select>
      </div>
    )
  }

  return (
    <Modal open onClose={onClose} title="Prepara lezioni dal calendario" closeDisabled={sending} dismissable={false}
      className="w-[min(620px,calc(100vw-32px))]">
      <p className="mt-1 text-meta text-muted-foreground">{formatEventDate(date)}</p>
      {calendar.isError && step === 'assign' && (
        <Alert tone="danger" className="mt-3">
          <p>Errore nel caricamento delle ore.</p>
          <Button variant="outline" className="mt-2 h-(--control-size)" onClick={() => void calendar.refetch()}>Riprova</Button>
        </Alert>
      )}
      {step === 'assign' && (
        <div className="mt-4 grid gap-3">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">Abbina le registrazioni</h3>
          <input ref={picker} type="file" accept={AUDIO_EXTENSIONS.join(',')} multiple hidden aria-label="Registrazioni"
            onChange={event => {
              const added = Array.from(event.target.files ?? []).map(file => ({ id: fileIdentity(file), file, eventKey: '' }))
              setRecordings(current => [...current, ...added])
              event.target.value = ''
            }} />
          <div>
            <Button variant="outline" className="h-(--control-size)" onClick={() => picker.current?.click()}><Plus aria-hidden />Aggiungi registrazioni</Button>
          </div>
          {recordings.length > 0 && (
            <fieldset className="grid gap-1">
              <legend className="text-meta text-muted-foreground">Come vuoi abbinarle?</legend>
              {([['parts', 'Parti della stessa lezione'], ['different', 'Lezioni diverse']] as const).map(([value, label]) => (
                <label key={value} className="flex min-h-(--control-size) cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-checked:bg-accent has-checked:text-accent-foreground">
                  <input type="radio" name="recording-mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="accent-link" />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          {mode === 'parts' && recordings.length > 0 && eventSelect(selectId, 'Ora della lezione', sameEvent, setSameEvent)}
          {recordings.length > 0 && (
            <ol aria-label="Registrazioni selezionate" className="grid gap-2">
              {assigned.map((recording, index) => {
                const { id, file, eventKey } = recording
                const number = index + 1
                const group = eventKey ? groups.get(eventKey) ?? [] : []
                const position = group.indexOf(recording)
                const issue = recordingProblem(file)
                return (
                  <li key={id} className="grid min-w-0 gap-1 rounded-lg border px-3 py-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="min-w-0 flex-1 wrap-anywhere text-sm">
                        {number}. {file.name} <span className="whitespace-nowrap text-meta text-muted-foreground">{formatBytes(file.size)}</span>
                      </p>
                      {group.length > 1 && ([-1, 1] as const).map(direction => {
                        const sibling = group[position + direction]
                        return <IconButton key={direction} icon={direction < 0 ? ArrowUp : ArrowDown} disabled={!sibling}
                          label={`Sposta ${number} ${direction < 0 ? 'su' : 'giù'}`}
                          onClick={() => {
                            if (sibling) setRecordings(current => moveItem(current, index, current.findIndex(item => item.id === sibling.id)))
                          }} />
                      })}
                      <IconButton icon={X} label={`Rimuovi registrazione ${number}`}
                        onClick={() => setRecordings(current => current.filter(recording => recording.id !== id))} />
                    </div>
                    {issue && <p className="text-meta text-danger">{issue}</p>}
                    {mode === 'different' && eventSelect(`${selectId}-${id}`, `Ora per la registrazione ${number}`, eventKey, value =>
                      setRecordings(current => current.map(item => item.id === id ? { ...item, eventKey: value } : item)),
                    )}
                  </li>
                )
              })}
            </ol>
          )}
          {mode === 'different' && events.map(event => {
            const group = groups.get(event.key)
            if (!group || group.length < 2) return null
            const key = partsKey(group)
            return (
              <label key={event.key} className="flex min-h-(--control-size) min-w-0 cursor-pointer items-center gap-3 rounded-lg bg-muted px-3 py-2 text-sm wrap-anywhere">
                <Checkbox label={`Parti della stessa lezione, ${eventLabel(event)}`} checked={confirmed.has(key)} onChange={checked => {
                  const next = new Set(confirmed)
                  if (checked) next.add(key)
                  else next.delete(key)
                  setConfirmed(next)
                }} />
                <span>Parti della stessa lezione <span className="block text-meta text-muted-foreground">{eventLabel(event)}</span></span>
              </label>
            )
          })}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-(--control-size)" onClick={onClose}>Annulla</Button>
            <Button className="h-(--control-size)" disabled={!mode || !recordings.length || !calendar.data || calendar.isError}
              onClick={() => chooseStep('review')}>Rivedi abbinamenti</Button>
          </div>
        </div>
      )}
      {step === 'review' && (
        <div className="mt-4 grid gap-3">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">Riepilogo degli abbinamenti</h3>
          {problem && <Alert tone="danger">{problem}</Alert>}
          {plan.ready.length > 0 && <>
            <p className="text-meta text-muted-foreground">Dopo l’invio, RT avvia trascrizione e rielaborazione.</p>
            <AssignmentList items={plan.ready} label="Lezioni da accodare" />
          </>}
          {plan.excluded.length > 0 && <AssignmentList items={plan.excluded} label="Registrazioni escluse" />}
          {sending && <p role="status" className="text-sm">Invio delle registrazioni…</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-(--control-size)" disabled={sending} onClick={() => chooseStep('assign')}>Correggi abbinamenti</Button>
            {plan.ready.length > 0 && <Button className="h-(--control-size)" disabled={sending} onClick={() => void submit()}>
              {plan.ready.length === 1 ? 'Accoda 1 lezione' : `Accoda ${plan.ready.length} lezioni`}
            </Button>}
          </div>
        </div>
      )}
      {step === 'result' && (
        <div className="mt-4 grid gap-3">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">Esito dell’invio</h3>
          {completed.length > 0 && <AssignmentList items={completed} label="Invii effettuati" />}
          {rejected.length > 0 && <AssignmentList items={rejected} label="Registrazioni escluse" />}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-(--control-size)" onClick={onClose}>Fatto</Button>
            {recordings.length > 0 && <Button className="h-(--control-size)" onClick={() => chooseStep('assign')}>Rivedi gli esclusi</Button>}
          </div>
        </div>
      )}
    </Modal>
  )
}

function AssignmentList({ items, label }: {
  items: Array<{ event?: CalendarEventView; recordings: Recording[]; reason?: string; jobId?: string }>
  label: string
}) {
  return (
    <section className="grid gap-1">
      <h4 className="text-meta font-semibold">{label}</h4>
      <ul aria-label={label} className="grid gap-2">
        {items.map(({ event, recordings, reason, jobId }) => (
          <li key={partsKey(recordings)} className="min-w-0 rounded-lg border px-3 py-2 text-meta wrap-anywhere">
            {event && <p className="font-semibold">{eventLabel(event)}</p>}
            <ol className={recordings.length > 1 && event ? 'list-decimal pl-5' : undefined}>
              {recordings.map(({ id, file }) => <li key={id}>{file.name}</li>)}
            </ol>
            {reason && <p className="mt-1 text-warning">{reason}</p>}
            {jobId && <Link className="inline-flex min-h-(--control-size) items-center text-link underline" to={`/job/${jobId}`}>Apri lavorazione</Link>}
          </li>
        ))}
      </ul>
    </section>
  )
}
