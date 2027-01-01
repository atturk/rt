import { PanelChoice, PanelRange, PanelRow, PanelSection, PanelSwitch } from '@/components/shell/ScreenSettings'
import { TIMER_DIGITS_MIN, TIMER_HEIGHT_MAX, timerDigits, timerPlaces, type TimerView } from '@/lib/studyTimerView'
import { StudyTimerPreview } from './StudyTimer'

const PLACES = [['bar', 'Barra'], ['button', 'Pulsante']] as const

/** Aspetto del timer, uguale nei pannelli di Studio e zen ma con valori separati. */
export function TimerRows({ view, onChange, prefix, canHideIcon = false }: { view: TimerView; onChange: (change: Partial<TimerView>) => void; prefix: string; canHideIcon?: boolean }) {
  const places = timerPlaces(view)
  return <PanelSection title="Timer">
    <PanelRow><StudyTimerPreview view={view} /></PanelRow>
    <PanelRange id={`${prefix}-timer-altezza`} label="Altezza della barra" min={0} max={TIMER_HEIGHT_MAX} step={5} value={view.height}
      text={view.height ? `${view.height}%` : 'Nascosta'} onChange={height => onChange({ height })}
      info={`Sotto il ${TIMER_DIGITS_MIN}% i numeri ${view.icon ? 'passano al pulsante' : 'non ci stanno'}.`} />
    {canHideIcon && <PanelSwitch id={`${prefix}-timer-icona`} label="Icona del timer" checked={view.icon} onChange={icon => onChange({ icon })}
      info="Spenta, il timer si apre e si avvia con T." />}
    <PanelSwitch id={`${prefix}-timer-colore`} label="Icona colorata come la barra" checked={view.icon && view.tint} disabled={!view.icon} onChange={tint => onChange({ tint })} />
    <PanelSwitch id={`${prefix}-timer-numeri`} label="Tempo rimasto in numeri" checked={view.digits && places.length > 0} disabled={!places.length} onChange={digits => onChange({ digits })} />
    <PanelChoice label="Posizione dei numeri" testId={`${prefix}-timer-posizione`} value={timerDigits({ ...view, digits: true }) ?? view.place} options={PLACES}
      onChange={place => onChange({ place })} disabled={!view.digits || !places.length} unavailable={PLACES.find(([place]) => !places.includes(place))?.[0]} />
  </PanelSection>
}
