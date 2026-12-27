import { ChevronRight, Compass, Eye, EyeOff, Info, LoaderCircle, Mic, RotateCcw, Type } from 'lucide-react'
import { useState } from 'react'

import { errorMessage } from '@/api/client'
import type { StudyUnit } from '@/api/recall'
import { predictionAverage, predictionDate, useSavePrediction, useStudyPredictions, type StudyPrediction } from '@/api/studyPredictions'
import { AnswerComposer } from '@/components/recall/AnswerComposer'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export const PREDICTIONS_HELP = 'Prima di studiare scrivi o di’ cosa ti aspetti da ogni unità, conoscendo solo il titolo. RT confronta la tua previsione con il testo: copertura (quanto avevi previsto), correttezza (quanto è giusto) e attinenza (quanto resti in tema).'

const SCORE_LABELS = [['copertura', 'Copertura'], ['correttezza', 'Correttezza'], ['attinenza', 'Attinenza']] as const

/** Anello di un punteggio da 0 a 100. */
export function ScoreRing({ label, value, size = 26 }: { label: string; value: number; size?: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground" data-testid="prediction-score">
      <span aria-hidden className="relative inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: `conic-gradient(var(--study-learned) ${value}%, color-mix(in oklch, var(--foreground) 22%, transparent) 0)` }}>
        <span className="absolute inset-[4px] rounded-full bg-background" />
      </span>
      <span>{label} <b className="font-semibold text-foreground">{value}</b></span>
    </span>
  )
}

/** Barre dei punteggi (popup dell'unità). */
export function ScoreBars({ prediction }: { prediction: StudyPrediction }) {
  return (
    <div className="grid gap-2">
      {SCORE_LABELS.map(([key, label]) => (
        <div key={key} className="flex items-center gap-2.5 text-meta">
          <span className="w-24 text-muted-foreground">{label}</span>
          <span className="relative h-1.5 flex-1 rounded-full bg-study-track" aria-hidden>
            <span className="absolute inset-y-0 left-0 rounded-full bg-study-learned" style={{ width: `${prediction.scores[key]}%` }} />
          </span>
          <b className="w-7 text-right font-semibold">{prediction.scores[key]}</b>
        </div>
      ))}
    </div>
  )
}

/**
 * Prima pagina dello Studio di una lezione: i titoli delle unità e, per ognuna, la previsione
 * dello studente (scritta o a voce) con i tre punteggi del confronto con il testo.
 */
export function StudyPredictions({ lessonId, title, units, onStart }: {
  lessonId: number
  title: string
  units: StudyUnit[]
  onStart: () => void
}) {
  const predictions = useStudyPredictions(lessonId)
  const saved = predictions.data?.units ?? {}
  const done = units.filter((u) => saved[u.id])
  const average = done.length ? Math.round(done.reduce((sum, u) => sum + predictionAverage(saved[u.id]), 0) / done.length) : null
  return (
    <section aria-labelledby="study-predictions-title" data-testid="study-predictions" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Tooltip content={PREDICTIONS_HELP} openOnClick>
            {(trigger) => (
              <button {...trigger} type="button" aria-label="Cos’è questa pagina" data-testid="study-predictions-help"
                className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring">
                <Compass className="size-5" aria-hidden />
              </button>
            )}
          </Tooltip>
          <h2 id="study-predictions-title" className="min-w-0 text-heading font-semibold leading-snug">{title}</h2>
        </div>
        <div className="flex items-center gap-3 text-meta text-muted-foreground">
          {average !== null && <span data-testid="study-predictions-summary">{done.length} di {units.length} previste · media {average}</span>}
          <Button variant="outline" onClick={onStart} data-testid="study-predictions-start">Inizia lo studio<ChevronRight aria-hidden /></Button>
        </div>
      </div>
      {predictions.isError && <Alert tone="danger">{errorMessage(predictions.error)}</Alert>}
      <ol className="overflow-hidden rounded-xl border">
        {units.map((unit) => <PredictionRow key={unit.id} lessonId={lessonId} unit={unit} prediction={saved[unit.id]} />)}
      </ol>
    </section>
  )
}

function PredictionRow({ lessonId, unit, prediction }: { lessonId: number; unit: StudyUnit; prediction?: StudyPrediction }) {
  const save = useSavePrediction(lessonId)
  const [editing, setEditing] = useState<null | 'text' | 'voice'>(null)
  const [text, setText] = useState('')
  const [usedVoice, setUsedVoice] = useState(false)
  const [showText, setShowText] = useState(false)
  const open = (mode: 'text' | 'voice') => { setText(''); setUsedVoice(mode === 'voice'); setEditing(mode); setShowText(false); save.reset() }
  const submit = () => {
    if (!text.trim()) return
    save.mutate({ unitId: unit.id, text, isVoice: usedVoice }, { onSuccess: () => setEditing(null) })
  }
  return (
    <li className={cn('border-b last:border-b-0', (editing || showText) && 'bg-muted/40')} data-testid="prediction-row" data-unit-id={unit.id}>
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-4 py-2.5">
        <span className="w-9 shrink-0 text-right text-meta text-muted-foreground">{unit.id}</span>
        <span className="min-w-0 flex-1 text-body">{unit.title}</span>
        {save.isPending ? (
          <span role="status" className="inline-flex items-center gap-2 text-meta text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Confronto…</span>
        ) : prediction && !editing ? (
          <div className="flex flex-wrap items-center gap-3.5">
            {SCORE_LABELS.map(([key, label]) => <ScoreRing key={key} label={label} value={prediction.scores[key]} />)}
            <IconButton label={showText ? 'Nascondi la previsione' : 'Vedi la previsione'} icon={showText ? EyeOff : Eye} aria-expanded={showText} onClick={() => setShowText((v) => !v)} data-testid="prediction-show" />
            <IconButton label="Rifai la previsione" icon={RotateCcw} onClick={() => open('text')} data-testid="prediction-redo" />
          </div>
        ) : !editing ? (
          <div className="flex items-center gap-1">
            <IconButton label="Previsione a voce" icon={Mic} onClick={() => open('voice')} data-testid="prediction-voice" />
            <IconButton label="Scrivi la previsione" icon={Type} onClick={() => open('text')} data-testid="prediction-write" />
          </div>
        ) : null}
      </div>
      {prediction && showText && !editing && (
        <div className="grid gap-1.5 pb-3.5 pl-[66px] pr-4" data-testid="prediction-text">
          <span className="text-meta text-muted-foreground">La tua previsione · {predictionDate(prediction)}</span>
          <p className="whitespace-pre-wrap text-body">{prediction.text}</p>
        </div>
      )}
      {editing && (
        <div className="pb-3.5 pl-[66px] pr-4 max-md:pl-4">
          <AnswerComposer
            lessonId={lessonId}
            resetKey={unit.id}
            value={text}
            onChange={setText}
            onTranscribed={() => setUsedVoice(true)}
            onSubmit={submit}
            busy={save.isPending}
            rows={3}
            autoRecord={editing === 'voice'}
            placeholder="Cosa pensi che tratti questa unità?"
            ariaLabel={`Previsione per ${unit.title}`}
            submitLabel="Confronta"
            submitSize="sm"
            submitShortcut="⌘Invio"
            textareaTestId="prediction-input"
            submitTestId="prediction-submit"
            extraRight={<Button variant="ghost" size="sm" onClick={() => setEditing(null)} className="text-muted-foreground">Annulla</Button>}
          />
          {save.isError && <Alert tone="danger" className="mt-2">{errorMessage(save.error)}</Alert>}
        </div>
      )}
    </li>
  )
}

/**
 * «Ora dillo tu» (facoltativo, Impostazioni › Aspetto e lettura): a fine unità lo studente racconta a
 * memoria cosa ha letto; i punteggi si confrontano con la previsione, se c'era.
 */
export function RecallAfterUnit({ lessonId, unitId, prediction, recall }: {
  lessonId: number
  unitId: string
  prediction?: StudyPrediction
  recall?: StudyPrediction
}) {
  const save = useSavePrediction(lessonId)
  const [editing, setEditing] = useState<null | 'text' | 'voice'>(null)
  const [text, setText] = useState('')
  const [usedVoice, setUsedVoice] = useState(false)
  const open = (mode: 'text' | 'voice') => { setText(''); setUsedVoice(mode === 'voice'); setEditing(mode); save.reset() }
  const submit = () => {
    if (!text.trim()) return
    save.mutate({ unitId, text, isVoice: usedVoice, kind: 'richiamo' }, { onSuccess: () => setEditing(null) })
  }
  return (
    <section aria-label="Ora dillo tu" data-testid="recall-after-unit" className="mt-8 grid gap-3 rounded-xl border border-dashed p-4">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-body font-semibold">Ora dillo tu</b>
        <Tooltip content="A testo chiuso, racconta cosa ricordi di questa unità. RT lo confronta con il testo e, se l’avevi fatta, con la tua previsione." openOnClick>
          {(trigger) => <button {...trigger} type="button" aria-label="Cos’è «Ora dillo tu»" className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"><Info className="size-4" aria-hidden /></button>}
        </Tooltip>
        <span className="flex-1" />
        {save.isPending ? (
          <span role="status" className="inline-flex items-center gap-2 text-meta text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Confronto…</span>
        ) : !editing && (
          <div className="flex items-center gap-1">
            {recall && <IconButton label="Rifai il racconto" icon={RotateCcw} onClick={() => open('text')} data-testid="recall-after-redo" />}
            {!recall && <IconButton label="Racconta a voce" icon={Mic} onClick={() => open('voice')} data-testid="recall-after-voice" />}
            {!recall && <IconButton label="Scrivi" icon={Type} onClick={() => open('text')} data-testid="recall-after-write" />}
          </div>
        )}
      </div>
      {recall && !editing && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-meta" data-testid="recall-after-scores">
          {SCORE_LABELS.map(([key, label]) => {
            const delta = prediction ? recall.scores[key] - prediction.scores[key] : null
            return (
              <span key={key} className="inline-flex items-center gap-1.5">
                <ScoreRing label={label} value={recall.scores[key]} />
                {delta !== null && <span className={cn(delta >= 0 ? 'text-success' : 'text-danger')}>{delta >= 0 ? '+' : '−'}{Math.abs(delta)}</span>}
              </span>
            )
          })}
          {prediction && <span className="text-muted-foreground">rispetto alla previsione</span>}
        </div>
      )}
      {editing && (
        <AnswerComposer
          lessonId={lessonId}
          resetKey={unitId}
          value={text}
          onChange={setText}
            onTranscribed={() => setUsedVoice(true)}
          onSubmit={submit}
          busy={save.isPending}
          rows={3}
          autoRecord={editing === 'voice'}
          placeholder="Cosa ricordi di questa unità?"
          ariaLabel="Racconto a memoria dell’unità"
          submitLabel="Confronta"
          submitSize="sm"
          submitShortcut="⌘Invio"
          textareaTestId="recall-after-input"
          submitTestId="recall-after-submit"
          extraRight={<Button variant="ghost" size="sm" onClick={() => setEditing(null)} className="text-muted-foreground">Annulla</Button>}
        />
      )}
      {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
    </section>
  )
}
