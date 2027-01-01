import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { allQuestionsKey } from '@/api/dailyReview'
import { useRecallRules, useSaveRecallVotes } from '@/api/recallRules'
import { PanelChoice, PanelRange, PanelRow, PanelSection, PanelSelect, PanelSwitch } from '@/components/shell/ScreenSettings'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { CONFIRM_DELETE_PREFERENCE, DAILY_REVIEW_PREFERENCE, usePreference } from '@/lib/preferences'
import { useRecallReviewPreference } from '@/lib/recallReviewPreference'
import { useReviewOptions } from '@/lib/reviewPrefs'

const LIMIT_ALL = 55
const DAILY_ALL = 105
const THRESHOLD_DEFAULT = 85

/** Soglia unica di tutta l'app: vale per ogni risposta aperta, qui, nella lezione e nello Studio. */
function useCorrectThreshold() {
  const rules = useRecallRules()
  const save = useSaveRecallVotes()
  const client = useQueryClient()
  const [draft, setDraft] = useState<number | null>(null)
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null)
  // Chiudendo il pannello si salva subito quello che aspettava.
  useEffect(() => () => {
    if (!pending.current) return
    clearTimeout(pending.current.timer)
    pending.current.run()
  }, [])
  const data = rules.data
  const set = (value: number) => {
    if (!data) return
    setDraft(value)
    if (pending.current) clearTimeout(pending.current.timer)
    const run = () => {
      pending.current = null
      save.mutate({ votes_enabled: data.votes_enabled, presave_check: data.presave_check, auto_refill: data.auto_refill, correct_threshold: value }, {
        onSuccess: () => { void client.invalidateQueries({ queryKey: allQuestionsKey }) },
        onSettled: () => { if (!pending.current) setDraft(null) },
      })
    }
    pending.current = { run, timer: setTimeout(run, 400) }
  }
  return { value: draft ?? data?.correct_threshold ?? THRESHOLD_DEFAULT, set, error: save.error, reset: save.reset }
}

/** Impostazioni della pagina Domande, sotto i filtri nello stesso pannello. */
export function QuestionSettings() {
  const [options, setOptions] = useReviewOptions()
  const [daily, setDaily] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  const [summary, setSummary] = useRecallReviewPreference()
  const [confirm, setConfirm] = usePreference(CONFIRM_DELETE_PREFERENCE, true)
  const threshold = useCorrectThreshold()
  return <>
    <PanelSection title="Ripasso">
      <PanelSelect id="review-ordine" label="Ordine" value={options.order} onChange={order => setOptions({ order })}
        options={[['scadenza', 'Per scadenza'], ['mescolate', 'Mescolate'], ['lezione', 'Per lezione']]} />
      <PanelRange id="review-quante" label="Domande per ripasso" min={5} max={LIMIT_ALL} step={5} value={options.limit || LIMIT_ALL}
        text={options.limit ? String(options.limit) : 'Tutte'} onChange={value => setOptions({ limit: value >= LIMIT_ALL ? 0 : value })} />
      <PanelSwitch id="review-origine" label="Mostra lezione e unità" checked={options.origin} onChange={origin => setOptions({ origin })} />
      <PanelSwitch id="pref-recall-review" label="Riepilogo a fine ripasso" checked={summary} onChange={setSummary}
        info="Ritrova le risposte da rivedere e i dubbi aperti sul testo." />
      <PanelSwitch id="recall-daily" label="Ripasso giornaliero" checked={daily !== false} onChange={setDaily}
        info="Apre la pagina sulle domande in scadenza, in base alle risposte che hai già dato." />
      {daily !== false && <PanelRange id="review-massimo" label="Massimo al giorno" min={5} max={DAILY_ALL} step={5} value={options.daily || DAILY_ALL}
        text={options.daily ? String(options.daily) : 'Nessuno'} onChange={value => setOptions({ daily: value >= DAILY_ALL ? 0 : value })}
        info="Solo per le domande in scadenza. In una lezione, in un'unità o scegliendole dai filtri ripassi quanto vuoi." />}
    </PanelSection>
    <PanelSection title="Risposte">
      <PanelChoice label="Valutazione" testId="review-valutazione" value={options.later ? 'fine' : 'subito'} options={[['subito', 'Subito'], ['fine', 'Alla fine']]}
        onChange={value => setOptions({ later: value === 'fine' })} info="Alla fine: rispondi a tutte le domande, poi vedi gli esiti uno dopo l'altro." />
      <PanelRange id="recall-correct-threshold" label="Corretta da" min={50} max={100} value={threshold.value} text={`${threshold.value}%`}
        valueTestId="correct-threshold-value" onChange={threshold.set}
        info="Una risposta aperta è corretta se correttezza, completezza e attinenza arrivano tutte a questo punteggio. Vale in tutta RT." />
      {threshold.error && <PanelRow><ActionErrorAlert error={threshold.error} onDismiss={threshold.reset} /></PanelRow>}
    </PanelSection>
    <PanelSection title="Gestione">
      <PanelSwitch id="pref-recall-confirm-delete" label="Conferma prima di eliminare" checked={confirm !== false} onChange={setConfirm} />
    </PanelSection>
  </>
}

