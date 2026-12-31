import { SETTINGS_SECTIONS } from './settings'
import { revealSetting, searchSettings, SETTINGS_ENTRIES } from './settingsSearch'

const name = (path: string) => SETTINGS_SECTIONS.find((s) => s.path === path)!.label
const find = (query: string) => searchSettings(query, SETTINGS_ENTRIES, name).map((e) => e.label)

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

describe('ricerca nelle Impostazioni', () => {
  it('trova le singole voci per nome o parola collegata, senza accenti', () => {
    expect(find('dislessia')).toEqual(['Font per dislessia'])
    expect(find('utilita minima')).toEqual(['Utilità minima (0–1)'])
    expect(find('scuro')).toEqual(['Tema'])
    expect(find('budget')).toEqual(['Soglia di spesa per lezione (USD)'])
    expect(find('  ')).toEqual([])
  })
  it('il nome della sezione restringe ma da solo non elenca tutte le sue voci', () => {
    expect(find('aspetto tema')).toEqual(['Tema'])
    expect(find('aspetto')).toEqual([])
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
