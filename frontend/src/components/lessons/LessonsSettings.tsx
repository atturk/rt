import { useSettings } from '@/api/settings'
import { useGeneralPreference } from '@/components/settings/useGeneralPreference'
import { PlanningSwitch } from '@/components/shared/PlanningSwitch'
import { PanelChoice, PanelSection, PanelSelect, PanelSwitch, ScreenSettings } from '@/components/shell/ScreenSettings'
import { SORT_OPTIONS, useLessonRows, type LessonsPrefs, type LessonsSort } from '@/lib/lessonsPage'
import { usePlanning } from '@/lib/planning'
import { usePreference } from '@/lib/preferences'

const SORTS = Object.entries(SORT_OPTIONS) as [LessonsSort, string][]
const BACKGROUNDS = [['colori', 'Colori'], ['grigi', 'Grigi'], ['niente', 'Niente']] as const

/** Impostazioni dell'elenco delle lezioni: com'è fatta ogni riga e come si compone l'elenco. */
export function LessonsSettingsPanel({ prefs, onPrefs, onClose }: {
  prefs: LessonsPrefs; onPrefs: (patch: Partial<LessonsPrefs>) => void; onClose: () => void
}) {
  const [rows, setRows, resetRows] = useLessonRows()
  const [missing, setMissing] = usePreference('calendar.missing-warning', true)
  const [, setPlanning] = usePlanning()
  const settings = useSettings()
  const background = useGeneralPreference()
  const shown = background.isPending ? background.variables.sfondo_gruppi : undefined
  const reset = () => {
    resetRows()
    setMissing(true)
    setPlanning(false)
    onPrefs({ sort: 'recenti' })
    background.mutate({ sfondo_gruppi: 'colori' })
  }
  return <ScreenSettings title="Impostazioni delle lezioni" testId="lessons-settings" onClose={onClose} onReset={reset}>
    <PanelSection title="Ogni riga">
      <PanelChoice label="Righe" testId="lessons-righe" value={rows.compact ? 'compatte' : 'comode'} options={[['comode', 'Comode'], ['compatte', 'Compatte']]}
        onChange={value => setRows({ compact: value === 'compatte' })} />
      <PanelSwitch id="lessons-anello" label="Anello di avanzamento" checked={rows.ring} onChange={ring => setRows({ ring })} />
      <PanelSwitch id="lessons-dettagli" label="Dettagli sotto il titolo" checked={rows.details} onChange={details => setRows({ details })} />
      <PanelChoice label="Il clic apre" testId="lessons-clic" value={rows.opens} options={[['lezione', 'Lezione'], ['studio', 'Studio']]} onChange={opens => setRows({ opens })} />
    </PanelSection>
    <PanelSection title="Elenco">
      <PanelSelect id="lessons-ordine" label="Ordine" value={prefs.sort} options={SORTS} onChange={sort => onPrefs({ sort })} />
      <PanelSwitch id="lessons-finite" label="Nascondi le lezioni finite" checked={rows.hideFinished} onChange={hideFinished => setRows({ hideFinished })}
        info="Finite: ogni unità è appresa o ignorata. Cercando si trovano lo stesso." />
      <PlanningSwitch />
      <PanelChoice label="Sfondo dei gruppi" testId="lessons-sfondo" value={shown ?? settings.data?.preferences?.sfondo_gruppi ?? 'colori'} options={BACKGROUNDS}
        onChange={sfondo_gruppi => background.mutate({ sfondo_gruppi })} />
      <PanelSwitch id="lessons-mancanti" label="Avviso lezioni mancanti" checked={missing !== false} onChange={setMissing}
        info="Un triangolo accanto al gruppo quando nel calendario c'è un'ora passata senza lezione." />
    </PanelSection>
  </ScreenSettings>
}
