import { PanelChoice, PanelRange, PanelRow, PanelSection, PanelSwitch } from '@/components/shell/ScreenSettings'
import { TIMER_DIGITS_MIN, TIMER_HEIGHT_MAX, timerDigits, timerFitsDigits, type TimerView } from '@/lib/studyTimerView'
import { StudyTimerPreview } from './StudyTimer'

const PLACES = [['bar', 'Barra'], ['button', 'Pulsante']] as const

/** Aspetto del timer, uguale nei pannelli di Studio e zen ma con valori separati. */
export function TimerRows({ view, onChange, prefix }: { view: TimerView; onChange: (change: Partial<TimerView>) => void; prefix: string }) {
  return <PanelSection title="Timer">
    <PanelRow><StudyTimerPreview view={view} /></PanelRow>
    <PanelRange id={`${prefix}-timer-altezza`} label="Altezza della barra" min={0} max={TIMER_HEIGHT_MAX} step={5} value={view.height}
      text={view.height ? `${view.height}%` : 'Nascosta'} onChange={height => onChange({ height })}
      info={`Sotto il ${TIMER_DIGITS_MIN}% i numeri passano al pulsante.`} />
    <PanelSwitch id={`${prefix}-timer-numeri`} label="Tempo rimasto in numeri" checked={view.digits} onChange={digits => onChange({ digits })} />
    <PanelChoice label="Posizione dei numeri" testId={`${prefix}-timer-posizione`} value={timerDigits({ ...view, digits: true })!} options={PLACES}
      onChange={place => onChange({ place })} disabled={!view.digits} unavailable={timerFitsDigits(view) ? undefined : 'bar'} />
  </PanelSection>
}
