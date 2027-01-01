import archiveSettings from '@/components/archive/ArchiveSettings.tsx?raw'
import calendarSettings from '@/components/calendar/CalendarSettings.tsx?raw'
import lessonSettings from '@/components/lesson/LessonSettings.tsx?raw'
import lessonsSettings from '@/components/lessons/LessonsSettings.tsx?raw'
import questionSettings from '@/components/recall/QuestionSettings.tsx?raw'
import speedReader from '@/components/study/SpeedReader.tsx?raw'
import studySettings from '@/components/study/StudySettings.tsx?raw'

import { SETTINGS_SECTIONS } from './settings'
import { revealSetting, SCREEN_ENTRIES, SCREENS, screenAddress, type ScreenId, searchSettings, SETTINGS_ENTRIES } from './settingsSearch'

const name = (path: string) => SETTINGS_SECTIONS.find((s) => s.path === path)!.label
const find = (query: string) => searchSettings(query, SETTINGS_ENTRIES, name).map((e) => e.label)

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

describe('ricerca nelle Impostazioni', () => {
  it('trova le singole voci per nome o parola collegata, senza accenti', () => {
    expect(find('utilita minima')).toEqual(['Utilità minima (0–1)'])
    expect(find('scuro')).toEqual(['Tema'])
    expect(find('budget')).toEqual(['Soglia di spesa per lezione (USD)'])
    expect(find('  ')).toEqual([])
  })
  it('il nome della sezione restringe ma da solo non elenca tutte le sue voci', () => {
    expect(find('aspetto tema')).toEqual(['Tema'])
    expect(find('aspetto')).toEqual([])
  })
  it('le voci delle schermate portano al pannello giusto; senza lezioni lo Studio non c’è', () => {
    const found = searchSettings('dislessia font', SCREEN_ENTRIES, id => SCREENS.find(s => s.id === id)!.label)
    expect(found).toEqual([expect.objectContaining({ section: 'lettura', label: 'Font per dislessia' })])
    expect(screenAddress('lettura', 7)).toBe('/studio/lezione/7?impostazioni=lettura')
    expect(screenAddress('zen', undefined)).toBeNull()
    expect(screenAddress('archivio', undefined)).toBe('/archivio?impostazioni=1')
  })
  it('ogni riga dei pannelli è nella ricerca, e viceversa', () => {
    // Righe che compaiono solo scegliendone un'altra.
    const nested = new Set(['Formule complesse', 'Tipo di clic', 'Tono', 'Tipo di rumore', 'Volume del rumore'])
    const studio = studySettings.indexOf('export function ZenSettingsPanel')
    const shared = ['Margini', 'Dimensione', 'Interlinea', 'Font']
    const timer = ['Altezza della barra', 'Tempo rimasto in numeri', 'Posizione dei numeri', 'Icona colorata come la barra']
    const sources: [ScreenId, string, string[]][] = [
      ['lezioni', lessonsSettings, []], ['lezione', lessonSettings, shared], ['archivio', archiveSettings, []], ['ripassi', questionSettings, []],
      ['calendario', calendarSettings, ['Giorni nel calendario', 'Orario del calendario']],
      ['studio', studySettings.slice(0, studio), [...shared, ...timer, 'Il tuo tempo di studio']],
      ['zen', studySettings.slice(studio), [...shared, ...timer, 'Icona del timer', 'Sfondo Irlen']],
      ['lettura', speedReader, ['Sfondo Irlen']],
    ]
    for (const [id, source, extra] of sources) {
      const rows = Array.from(source.matchAll(/<Panel(?:Switch|Range|Choice|Select)\b[^>]*?\blabel="([^"]+)"/g), match => match[1])
      const listed = SCREEN_ENTRIES.filter(entry => entry.section === id).map(entry => entry.label)
      expect({ id, righe: listed.toSorted() }).toEqual({ id, righe: [...rows.filter(row => !nested.has(row)), ...extra].toSorted() })
    }
  })
  it('ogni voce compare una volta sola nel suo gruppo', () => {
    const keys = SETTINGS_ENTRIES.map((e) => `${e.section}/${e.anchor}/${e.label}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('evidenzia la riga dentro il suo gruppo, o il gruppo se la riga non c’è', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<p data-setting="Beta" id="altra"></p><section id="gruppo"><p data-setting="Beta" id="riga"></p></section>'
    revealSetting('Beta', 'gruppo')
    vi.advanceTimersByTime(10)
    expect(document.querySelector('[data-setting-found]')!.id).toBe('riga')
    vi.advanceTimersByTime(2000)
    expect(document.querySelector('[data-setting-found]')).toBeNull()
    revealSetting('Assente', 'gruppo')
    vi.advanceTimersByTime(900)
    expect(document.querySelector('[data-setting-found]')!.id).toBe('gruppo')
  })
})
