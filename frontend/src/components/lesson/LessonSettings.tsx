import { useEffect, useMemo, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@codemirror/view'

import { useSettings } from '@/api/settings'
import { useStudyLesson } from '@/api/recall'
import { PanelChoice, PanelSection, PanelSwitch, ScreenSettings, TextRows } from '@/components/shell/ScreenSettings'
import { resolveStudyStatus, type CustomStudyStatus } from '@/components/study/studyProgress'
import { usePreference } from '@/lib/preferences'
import { studyFontStack, useScreenText } from '@/lib/studyText'
import { setUnitStatuses } from './lessonUnits'

export type LessonImages = 'intere' | 'ridotte' | 'nascoste'

const useLessonMinutes = () => usePreference('lessons.minuto-sotto-titoli', true)
const useLessonStatuses = () => usePreference('lessons.stato-sui-titoli', false)
const useLessonImages = () => usePreference<LessonImages>('lessons.immagini', 'intere')

/** Attributi e variabili CSS del documento (index.css, `.rt-lesson-text`) secondo le impostazioni. */
export function useLessonTextProps() {
  const text = useScreenText('lezione')
  const [minutes] = useLessonMinutes()
  const [images] = useLessonImages()
  return {
    wide: text.margins !== null,
    margins: text.margins === null ? undefined : { '--lesson-margin': `${text.margins}%` } as CSSProperties,
    document: {
      className: 'rt-lesson-text',
      'data-minutes': minutes ? undefined : 'nascosti',
      'data-images': images === 'intere' ? undefined : images,
      style: { '--lesson-scale': text.scale, '--lesson-line': text.line, '--lesson-font': studyFontStack(text.font) } as CSSProperties,
    },
  }
}

/** Impostazioni della pagina della lezione: cosa si vede nel testo, arricchimento, modifica e testo. */
export function LessonSettingsPanel({ onClose }: { onClose: () => void }) {
  const text = useScreenText('lezione')
  const [minutes, setMinutes] = useLessonMinutes()
  const [statuses, setStatuses] = useLessonStatuses()
  const [images, setImages] = useLessonImages()
  const [inline, setInline] = usePreference<'segnaposto' | 'riga'>('enrichment.idee-nel-testo', 'segnaposto')
  const [shown, setShown] = usePreference<'arricchimento' | 'sempre'>('enrichment.idee-visibili', 'arricchimento')
  const [toolbar, setToolbar] = usePreference('editor.toolbar', false)
  const reset = () => {
    text.reset(); setMinutes(true); setStatuses(false); setImages('intere'); setInline('segnaposto'); setShown('arricchimento'); setToolbar(false)
  }
  return <ScreenSettings title="Impostazioni della lezione" testId="lesson-settings" onClose={onClose} onReset={reset}>
    <PanelSection title="Cosa mostrare">
      <PanelSwitch id="lesson-minuti" label="Minuto sotto i titoli" checked={minutes} onChange={setMinutes} />
      <PanelSwitch id="lesson-stati" label="Stato di studio sui titoli" checked={statuses} onChange={setStatuses} info="L’icona dello stato dell’unità, quella che si cambia nello Studio." />
      <PanelChoice label="Immagini" testId="lesson-immagini" value={images} options={[['intere', 'Intere'], ['ridotte', 'Ridotte'], ['nascoste', 'Nascoste']]} onChange={setImages} />
    </PanelSection>
    <PanelSection title="Arricchimento">
      <PanelChoice label="Idee nel testo" value={inline} options={[['segnaposto', 'Segnaposto'], ['riga', 'Riga']]} onChange={setInline}
        info="Come compaiono le idee dell'arricchimento in fondo alle unità" />
      <PanelChoice label="Proposte nel testo" value={shown} options={[['arricchimento', 'Con Arricchimento'], ['sempre', 'Sempre']]} onChange={setShown}
        info="Le idee non ancora generate compaiono in fondo alle unità solo col pannello Arricchimento aperto, oppure sempre" />
    </PanelSection>
    <PanelSection title="Modifica">
      <PanelSwitch id="lesson-toolbar" label="Barra di formattazione" checked={toolbar} onChange={setToolbar}
        info="La barra sopra il testo per grassetto, corsivo, liste e link." />
    </PanelSection>
    <TextRows text={text} prefix="lesson" />
  </ScreenSettings>
}

/** Stato di studio in fondo ai titoli delle unità, se acceso. */
export function UnitStatusPortals({ lessonId, view, unitIds, sourceKey }: { lessonId: number; view: EditorView | null; unitIds: string[]; sourceKey: string | number }) {
  const [enabled] = useLessonStatuses()
  const study = useStudyLesson(enabled ? lessonId : null)
  const custom = useSettings().data?.stati_studio as CustomStudyStatus[] | undefined
  const slots = useMemo(() => Object.fromEntries((enabled ? unitIds : []).map(id => {
    const element = window.document.createElement('span')
    element.className = 'rt-unit-status'
    return [id, element]
  })), [enabled, unitIds])
  useEffect(() => { view?.dispatch({ effects: setUnitStatuses.of(slots) }) }, [view, slots, sourceKey])
  return <>{Object.entries(slots).map(([id, element]) => {
    const { icon: Icon, label, className } = resolveStudyStatus(study.data?.units.find(unit => unit.id === id)?.status ?? 'da-imparare', custom)
    return createPortal(<span role="img" aria-label={`Stato: ${label.toLocaleLowerCase('it')}`}><Icon aria-hidden className={`size-4 ${className}`} /></span>, element, id)
  })}</>
}
