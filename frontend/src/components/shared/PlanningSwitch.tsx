import { PanelSwitch } from '@/components/shell/ScreenSettings'
import { usePlanning } from '@/lib/planning'

/** Lo stesso interruttore nelle impostazioni di Lezioni e del Calendario. */
export function PlanningSwitch() {
  const [planning, setPlanning] = usePlanning()
  return <PanelSwitch id="lessons-pianificazione" label="Abilita pianificazione" checked={planning} onChange={setPlanning}
    info="Per preparare le prossime lezioni: dai loro una data futura e le trovi in «In programma», dalla più vicina. L'audio puoi aggiungerlo dopo." />
}
