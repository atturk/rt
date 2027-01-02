import { useState } from 'react'

import { calendarTransferApi } from '@/api/calendar'
import { CalendarScheduleSettings } from '@/components/settings/CalendarScheduleSettings'
import { PlanningSwitch } from '@/components/shared/PlanningSwitch'
import { SettingsInfoButton } from '@/components/settings/ui'
import { PanelRange, PanelRow, PanelSection, PanelSwitch, ScreenSettings } from '@/components/shell/ScreenSettings'
import { Alert } from '@/components/ui/alert'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { ALL_CALENDAR_DAYS, CALENDAR_DAY_LETTERS, CALENDAR_DAY_NAMES, DEFAULT_CALENDAR_DAYS, DEFAULT_CALENDAR_VIEW, hoursOnWeekday, useCalendarDays, useCalendarOptions } from '@/lib/calendarDays'
import { usePlanning } from '@/lib/planning'
import { cn } from '@/lib/utils'

const clock = (hour: number) => `${String(Math.floor(hour)).padStart(2, '0')}:${hour % 1 ? '30' : '00'}`

/** Impostazioni del calendario: giornata mostrata, contenuto di ogni ora e scambio dell'orario. */
export function CalendarSettingsPanel({ onClose }: { onClose: () => void }) {
  const [options, setOptions] = useCalendarOptions()
  const [, setDays] = useCalendarDays()
  const [, setPlanning] = usePlanning()
  const [error, setError] = useState<string | null>(null)
  return <ScreenSettings title="Impostazioni del calendario" testId="calendar-settings" onClose={onClose}
    onReset={() => { setOptions(DEFAULT_CALENDAR_VIEW); setDays([...DEFAULT_CALENDAR_DAYS]); setPlanning(false) }}>
    <PanelSection title="Giornata">
      <CalendarDaysRow />
      <PanelRange id="calendar-inizio" label="Inizia alle" min={6} max={12} step={0.5} value={options.start} text={clock(options.start)} onChange={start => setOptions({ start })}
        info="Nella vista settimana. Le ore di lezione prima o dopo si vedono comunque." />
      <PanelRange id="calendar-fine" label="Finisce alle" min={14} max={23.5} step={0.5} value={options.end} text={clock(options.end)} onChange={end => setOptions({ end })} />
    </PanelSection>
    <PanelSection title="Ogni ora">
      <PanelSwitch id="calendar-docente" label="Docente" checked={options.teacher} onChange={teacher => setOptions({ teacher })} />
      <PanelSwitch id="calendar-annullate" label="Ore annullate" checked={options.cancelled} onChange={cancelled => setOptions({ cancelled })} />
      <PlanningSwitch />
    </PanelSection>
    <PanelSection title="Orario">
      <CalendarScheduleSettings onError={setError} />
      {error && <div className="px-4 py-2"><Alert tone="danger">{error}</Alert></div>}
    </PanelSection>
  </ScreenSettings>
}

/** Giorni mostrati nel calendario: chi non ha lezione nel fine settimana toglie sabato e domenica.
 *  Nascondere un giorno cambia solo la vista: l'orario resta e ricompare riaccendendolo. */
function CalendarDaysRow() {
  const [days, setDays] = useCalendarDays()
  const [pending, setPending] = useState<{ day: number; hours: number } | null>(null)
  const [checking, setChecking] = useState(false)
  const hide = async (day: number) => {
    setChecking(true)
    try {
      const hours = hoursOnWeekday(await calendarTransferApi.export(), day)
      if (hours > 0) setPending({ day, hours })
      else setDays(days.filter(d => d !== day))
    } catch {
      // Orario non leggibile: meglio chiedere comunque.
      setPending({ day, hours: 0 })
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      <PanelRow setting="Giorni nel calendario">
        <span className="flex items-center gap-1">Giorni nel calendario<SettingsInfoButton label="Giorni nel calendario" info="Un giorno nascosto tiene il suo orario: riaccendendolo ricompare." /></span>
          <div className="flex gap-1" role="group" aria-label="Giorni nel calendario" data-testid="calendar-days">
            {ALL_CALENDAR_DAYS.map(day => {
              const on = days.includes(day)
              return (
                <Tooltip key={day} content={CALENDAR_DAY_NAMES[day]}>
                  {trigger => (
                    <button
                      {...trigger}
                      type="button"
                      aria-pressed={on}
                      aria-label={CALENDAR_DAY_NAMES[day]}
                      disabled={checking || (on && days.length === 1)}
                      onClick={() => { if (on) void hide(day); else setDays([...days, day]) }}
                      className={cn(
                        'size-8 rounded-md border text-meta font-medium transition-colors disabled:cursor-not-allowed',
                        on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:bg-muted',
                      )}
                    >
                      {CALENDAR_DAY_LETTERS[day]}
                    </button>
                  )}
                </Tooltip>
              )
            })}
          </div>
      </PanelRow>
      <ConfirmDialog
        open={pending !== null}
        title={pending ? `Nascondere il ${CALENDAR_DAY_NAMES[pending.day]}?` : ''}
        confirmLabel="Nascondi"
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) setDays(days.filter(d => d !== pending.day))
          setPending(null)
        }}
      >
        {pending && pending.hours > 0 && (
          <p>
            In una o più settimane ci sono ore di lezione il {CALENDAR_DAY_NAMES[pending.day]}. La scelta vale per tutto il
            calendario: non le vedrai più.
          </p>
        )}
        <p className={pending && pending.hours > 0 ? 'mt-2' : undefined}>
          L&apos;orario del {pending ? CALENDAR_DAY_NAMES[pending.day] : ''} resta salvato: se riaccendi il giorno, ricompare com&apos;era.
        </p>
      </ConfirmDialog>
    </>
  )
}
