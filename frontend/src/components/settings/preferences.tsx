import { useEffect, useState } from 'react'

import { type Settings, useSaveRewrite } from '@/api/settings'
import { timeAverages, useStudyTimes } from '@/api/studySessions'
import { Input } from '@/components/ui/input'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { useCopyFormat } from '@/lib/copyFormat'
import { usePreference } from '@/lib/preferences'
import { useSourceDefaults, type SourceDefault, type SourceKind } from '@/lib/sourceDefaults'
import { ExtractOptions, UseOptions } from '@/components/sources/SourceControls'
import { useHighlighterPrefs, useRsvpPrefs, type RsvpPreference } from '@/lib/studyPrefs'
import { STUDY_FONTS, studyFontAvailable, studyFontStack, useStudyFont, useStudyTextScale, type StudyFont } from '@/lib/studyText'
import type { ThemePreference } from '@/lib/theme'
import { clampRate } from '@/lib/playbackRate'
import { ZOOM_LEVELS, getZoom, isAppWindow, setZoom } from '@/lib/zoom'
import { SettingsGroup, SettingsMatrix, SettingsRow, SettingsSelect as Select, SettingsSwitch } from './ui'
import { useAutoSave } from './useAutoSave'
import { StudyStatusesSection } from './StudyStatusesSection'
import { useGeneralPreference } from './useGeneralPreference'

export function AppearanceSection({ settings }: { settings: Settings }) {
  const [theme, setTheme] = usePreference<ThemePreference>('theme', 'sistema')
  const [ideasInlineStyle, setIdeasInlineStyle] = usePreference<'segnaposto' | 'riga'>('enrichment.idee-nel-testo', 'segnaposto')
  const [ideasShown, setIdeasShown] = usePreference<'arricchimento' | 'sempre'>('enrichment.idee-visibili', 'arricchimento')
  const [rsvp, setRsvp] = useRsvpPrefs()
  const [copy, setCopy] = useCopyFormat()
  const [rate, setRate] = usePreference('audio.rate', 1)
  const [playerFollowsUnit, setPlayerFollowsUnit] = usePreference('study.player-follows-unit', true)
  const [mediaOpen, setMediaOpen] = usePreference('study.media-aperti', false)
  const [recallAfterUnit, setRecallAfterUnit] = usePreference('study.ora-dillo-tu', false)
  const [startFromPredictions, setStartFromPredictions] = usePreference('study.parti-da-previsioni', true)
  const [predictionInZen, setPredictionInZen] = usePreference('study.previsione-in-zen', true)
  const [highlighter, setHighlighter] = useHighlighterPrefs()
  const [pdfQr, setPdfQr] = usePreference('pdf.qr-sito', true)
  const [revealSaved, setRevealSaved] = usePreference('file.mostra-salvati', true)
  const [zoom, setZoomState] = useState(getZoom)
  const [textFont, setTextFont] = useStudyFont()
  const [textScale, setTextScale] = useStudyTextScale()
  // Seravek e Avenir ci sono solo sul Mac: si mostrano i font installati, più quello salvato.
  const [availableFonts] = useState(() => new Set(STUDY_FONTS.filter(([v]) => studyFontAvailable(v)).map(([v]) => v)))
  const save = useGeneralPreference()
  const preferences = settings.preferences ?? { modalita_scaletta: 'auto' as const, secondi_approvazione: 10, sfondo_gruppi: 'colori' as const, modalita_arricchimento: 'manuale' as const, chiusura_x: 'background' as const, avvia_all_accesso: true }

  const [wpmEdit, setWpmEdit] = useState<{ base: number; value: number } | null>(null)
  const [pauseEdit, setPauseEdit] = useState<{ base: number; value: number } | null>(null)
  const wpmDraft = wpmEdit && wpmEdit.base === rsvp.wpm ? wpmEdit.value : rsvp.wpm
  const pauseDraft = pauseEdit && pauseEdit.base === rsvp.pauseMs ? pauseEdit.value : rsvp.pauseMs

  const rsvpMutation = {
    mutate: (next: RsvpPreference, opts?: { onSuccess?: () => void; onError?: (e: unknown) => void }) => {
      (setRsvp as (v: RsvpPreference, o?: { onSuccess?: () => void; onError?: (e: unknown) => void }) => void)(next, opts)
    },
  }
  const wpmValid = Number.isFinite(wpmDraft) && wpmDraft >= 100 && wpmDraft <= 900
  const pauseValid = Number.isFinite(pauseDraft) && pauseDraft >= 0 && pauseDraft <= 1200
  const wpmAuto = useAutoSave(rsvpMutation, { ...rsvp, wpm: wpmDraft }, {
    delay: 600,
    enabled: wpmValid,
    initial: rsvp,
    equals: (a, b) => a.wpm === b.wpm,
  })
  const pauseAuto = useAutoSave(rsvpMutation, { ...rsvp, pauseMs: pauseDraft }, {
    delay: 600,
    enabled: pauseValid,
    initial: rsvp,
    equals: (a, b) => a.pauseMs === b.pauseMs,
  })

  const [bgStatus, setBgStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  useEffect(() => {
    const onZoomChange = (e: Event) => {
      const z = (e as CustomEvent<{ zoom: number }>).detail?.zoom
      setZoomState(z ?? getZoom())
    }
    window.addEventListener('rt-zoom-change', onZoomChange)
    return () => window.removeEventListener('rt-zoom-change', onZoomChange)
  }, [])

  return <>
    <SettingsGroup id="aspetto" title="Aspetto">
      <SettingsRow
        label="Tema"
        htmlFor="pref-theme"
        control={
          <SlideToggle
            label="Tema"
            value={theme}
            onChange={setTheme}
            options={[{ value: 'sistema', label: 'Sistema' }, { value: 'chiaro', label: 'Chiaro' }, { value: 'scuro', label: 'Scuro' }]}
          />
        }
      />
      <SettingsRow
        label="Idee nel testo"
        info="Come compaiono le idee dell'arricchimento in fondo alle unità"
        control={
          <SlideToggle
            label="Idee nel testo"
            value={ideasInlineStyle}
            onChange={setIdeasInlineStyle}
            options={[{ value: 'segnaposto', label: 'Segnaposto' }, { value: 'riga', label: 'Riga' }]}
          />
        }
      />
      <SettingsRow
        label="Proposte nel testo"
        info="Le idee non ancora generate compaiono in fondo alle unità solo col pannello Arricchimento aperto, oppure sempre"
        control={
          <SlideToggle
            label="Proposte nel testo"
            value={ideasShown}
            onChange={setIdeasShown}
            options={[{ value: 'arricchimento', label: 'Con Arricchimento' }, { value: 'sempre', label: 'Sempre' }]}
          />
        }
      />
      <SettingsRow
        label="Sfondo dei gruppi in Lezioni"
        htmlFor="pref-sfondo"
        status={{ status: bgStatus, error: save.error ? 'Salvataggio non riuscito.' : null, retry: () => {} }}
        control={
          <Select
            id="pref-sfondo"
            className="w-full @sm:w-60"
            value={preferences.sfondo_gruppi}
            disabled={save.isPending}
            onChange={(e) => {
              const next = e.target.value as typeof preferences.sfondo_gruppi
              setBgStatus('saving')
              save.mutate({ sfondo_gruppi: next }, {
                onSuccess: () => {
                  setBgStatus('saved')
                  setTimeout(() => setBgStatus(s => s === 'saved' ? 'idle' : s), 1500)
                },
                onError: () => setBgStatus('error'),
              })
            }}
          >
            <option value="colori">Colori</option>
            <option value="grigi">Grigi</option>
            <option value="niente">Niente</option>
          </Select>
        }
      />
      {isAppWindow() && (
        <SettingsRow
          label="Zoom"
          htmlFor="pref-zoom"
          info="Solo su questo dispositivo. Nell'app anche con Cmd + e Cmd − (Ctrl su Windows)."
          control={
            <Select id="pref-zoom" className="w-full @sm:w-28" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
              {ZOOM_LEVELS.map(level => (
                <option key={level} value={level}>{Math.round(level * 100)}%</option>
              ))}
            </Select>
          }
        />
      )}
    </SettingsGroup>
    <SettingsGroup id="testo-studio" title="Testo dello Studio">
      <SettingsRow
        label="Font"
        htmlFor="pref-study-font"
        control={
          <div className="flex w-full items-center gap-2 @sm:w-60">
            <Select id="pref-study-font" className="min-w-0 flex-1" value={textFont} onChange={e => setTextFont(e.target.value as StudyFont)}>
              {STUDY_FONTS.filter(([v]) => v === textFont || availableFonts.has(v)).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
            <span aria-hidden="true" className="shrink-0 text-heading" style={{ fontFamily: studyFontStack(textFont) }}>Aa</span>
          </div>
        }
      />
      <SettingsRow
        label="Dimensione"
        htmlFor="pref-study-scale"
        control={
          <Select id="pref-study-scale" className="w-full @sm:w-28" value={textScale.toFixed(1)} onChange={e => setTextScale(Number(e.target.value))}>
            {Array.from({ length: 13 }, (_, i) => (8 + i) / 10).map(n => <option key={n} value={n.toFixed(1)}>{Math.round(n * 100)}%</option>)}
          </Select>
        }
      />
      <SettingsSwitch
        id="pref-study-player-follows-unit"
        label="Il player segue l'unità"
        checked={playerFollowsUnit}
        onChange={setPlayerFollowsUnit}
      />
      <SettingsSwitch
        id="pref-study-media-aperti"
        label="Media dell'unità sempre aperti"
        info="Le immagini dell'unità si aprono da sole sotto il titolo, anche nella modalità zen. Spento, restano dietro la graffetta (tasto M)."
        checked={mediaOpen}
        onChange={setMediaOpen}
      />
      <SettingsSwitch
        id="pref-study-arrows"
        label="Frecce ← → tra le unità"
        checked={highlighter.arrows}
        onChange={arrows => setHighlighter({ ...highlighter, arrows })}
      />
      <SettingsSwitch
        id="pref-study-parti-da-previsioni"
        label="Inizia dalle previsioni"
        info="Se tutte le unità della lezione sono ancora «Da imparare», lo Studio si apre sulla pagina delle previsioni (l’icona della bussola). Spento, parte dalla prima unità e le previsioni restano a un clic."
        checked={startFromPredictions}
        onChange={setStartFromPredictions}
      />
      <SettingsSwitch
        id="pref-study-previsione-in-zen"
        label="Previsione nella modalità zen"
        info="Il tondino con la bussola accanto al titolo dell’unità, che apre la tua previsione. Spento, in zen non compare."
        checked={predictionInZen}
        onChange={setPredictionInZen}
      />
      <SettingsSwitch
        id="pref-study-ora-dillo-tu"
        label="«Ora dillo tu» a fine unità"
        info="A fine unità racconti a memoria cosa ricordi. RT lo confronta con il testo e, se l’avevi fatta, con la previsione della prima pagina."
        checked={recallAfterUnit}
        onChange={setRecallAfterUnit}
      />
    </SettingsGroup>
    <StudyStatusesSection settings={settings} />
    <StudySessionsSection />
    <SettingsGroup id="copia" title="Copia" description="Formattazione conservata quando copi dalle lezioni.">
      <SettingsSwitch id="copy-bold" label="Grassetto" checked={copy.bold} onChange={bold => setCopy({ ...copy, bold })} />
      <SettingsSwitch id="copy-italic" label="Corsivo" checked={copy.italic} onChange={italic => setCopy({ ...copy, italic })} />
      <SettingsSwitch id="copy-highlights" label="Evidenziazioni" checked={copy.highlights} onChange={highlights => setCopy({ ...copy, highlights })} />
      <SettingsSwitch id="copy-color" label="Colore del testo" checked={copy.color} onChange={color => setCopy({ ...copy, color })} />
    </SettingsGroup>
    <SettingsGroup id="pdf" title="PDF esportati">
      <SettingsSwitch
        id="pdf-qr-sito"
        label="Logo e QR di RT («Rielaborato con RT») nella prima pagina"
        checked={pdfQr}
        onChange={setPdfQr}
      />
    </SettingsGroup>
    {isAppWindow() && (
      <SettingsGroup id="file-salvati" title="File salvati">
        <SettingsSwitch
          id="file-mostra-salvati"
          label={navigator.platform.includes('Win') ? 'Mostra in Esplora file i file appena salvati' : 'Mostra nel Finder i file appena salvati'}
          checked={revealSaved}
          onChange={setRevealSaved}
        />
      </SettingsGroup>
    )}
    <SettingsGroup id="lettura-veloce" title="Lettura veloce">
      <SettingsRow
        label="Velocità (parole/min)"
        htmlFor="rsvp-wpm"
        status={wpmAuto}
        control={
          <Input
            id="rsvp-wpm"
            type="number"
            min={100}
            max={900}
            step={25}
            className="w-full @sm:w-24"
            value={Number.isFinite(wpmDraft) ? wpmDraft : ''}
            onChange={e => setWpmEdit({ base: rsvp.wpm, value: e.target.valueAsNumber })}
            onBlur={wpmAuto.flush}
          />
        }
      />
      <SettingsRow
        label="Lettera di fuoco"
        htmlFor="rsvp-orp"
        control={
          <Select id="rsvp-orp" className="w-full @sm:w-60" value={rsvp.orp} onChange={e => setRsvp({ ...rsvp, orp: e.target.value as RsvpPreference['orp'] })}>
            <option value="prima">Prima</option>
            <option value="bilanciata">Bilanciata</option>
            <option value="dopo">Dopo</option>
          </Select>
        }
      />
      <SettingsRow
        label="Pausa dopo la frase (ms)"
        htmlFor="rsvp-pause"
        status={pauseAuto}
        control={
          <Input
            id="rsvp-pause"
            type="number"
            min={0}
            max={1200}
            step={50}
            className="w-full @sm:w-24"
            value={Number.isFinite(pauseDraft) ? pauseDraft : ''}
            onChange={e => setPauseEdit({ base: rsvp.pauseMs, value: e.target.valueAsNumber })}
            onBlur={pauseAuto.flush}
          />
        }
      />
      <SettingsSwitch id="rsvp-autostart" label="Parti subito dalla parola selezionata" checked={rsvp.autoStartSelection} onChange={autoStartSelection => setRsvp({ ...rsvp, autoStartSelection })} />
      <SettingsSwitch id="rsvp-dyslexic" label="Font per dislessia" checked={rsvp.dyslexic} onChange={dyslexic => setRsvp({ ...rsvp, dyslexic })} />
      <SettingsSwitch id="rsvp-sound" label="Suono a ogni parola" checked={rsvp.sound} onChange={sound => setRsvp({ ...rsvp, sound })} />
    </SettingsGroup>
    <SettingsGroup id="audio" title="Audio">
      <SettingsRow
        label="Velocità di riproduzione"
        htmlFor="pref-audio-rate"
        control={
          <Select id="pref-audio-rate" className="w-full @sm:w-28" value={rate} onChange={e => setRate(clampRate(Number(e.target.value)))}>
            {[...new Set([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, rate])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{String(n).replace('.', ',')}×</option>)}
          </Select>
        }
      />
    </SettingsGroup>
  </>
}

export function OutlineSettingsSection({ settings }: { settings: Settings }) {
  const save = useGeneralPreference()
  const preferences = settings.preferences ?? { modalita_scaletta: 'auto' as const, secondi_approvazione: 10, sfondo_gruppi: 'colori' as const, modalita_arricchimento: 'manuale' as const, chiusura_x: 'background' as const, avvia_all_accesso: true }
  const propMode = preferences.modalita_scaletta ?? 'auto'
  const [draftMode, setDraftMode] = useState<{ prop: string; value: 'auto' | 'timer' | 'manual' } | null>(null)
  const mode = draftMode && draftMode.prop === propMode ? draftMode.value : propMode
  const [modeStatus, setModeStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  function selectMode(next: 'auto' | 'timer' | 'manual') {
    setDraftMode({ prop: propMode, value: next })
    setModeStatus('saving')
    save.mutate(
      { modalita_scaletta: next },
      {
        onSuccess: () => {
          setModeStatus('saved')
          setTimeout(() => setModeStatus((s) => (s === 'saved' ? 'idle' : s)), 1500)
        },
        onError: () => setModeStatus('error'),
      },
    )
  }

  return (
    <SettingsGroup id="scaletta" title="Scaletta">
      <SettingsRow
        label="Approvazione della scaletta"
        htmlFor="pref-scaletta-mode"
        info="Scegli se la lavorazione procede subito dopo aver preparato la scaletta, aspetta qualche secondo o attende sempre la tua conferma."
        status={{ status: modeStatus, error: save.error ? 'Salvataggio non riuscito.' : null, retry: () => selectMode(mode) }}
        control={
          <Select id="pref-scaletta-mode" className="w-full @sm:w-64" value={mode} disabled={save.isPending} onChange={e => selectMode(e.target.value as 'auto' | 'timer' | 'manual')}>
            <option value="auto">Procedi da sola</option>
            <option value="timer">Attendi qualche secondo</option>
            <option value="manual">Aspetta sempre me</option>
          </Select>
        }
      />
      {mode === 'timer' && <OutlineTimerRow initialSeconds={preferences.secondi_approvazione || 10} save={save} />}
    </SettingsGroup>
  )
}

function OutlineTimerRow({ initialSeconds, save }: { initialSeconds: number; save: ReturnType<typeof useGeneralPreference> }) {
  const [draft, setDraft] = useState<{ base: number; value: number } | null>(null)
  const seconds = draft && draft.base === initialSeconds ? draft.value : initialSeconds
  const valid = Number.isFinite(seconds) && seconds >= 1 && seconds <= 3600
  const autoSave = useAutoSave(save, seconds, {
    delay: 600,
    enabled: valid,
    initial: initialSeconds,
    serialize: (val) => ({ modalita_scaletta: 'timer' as const, secondi_approvazione: val }),
  })
  return (
    <SettingsRow
      label="Approva da sola dopo (secondi)"
      htmlFor="pref-secondi"
      status={autoSave}
      control={
        <Input
          id="pref-secondi"
          type="number"
          required
          min={1}
          max={3600}
          className="w-full @sm:w-24"
          value={Number.isFinite(seconds) ? seconds : ''}
          onChange={e => setDraft({ base: initialSeconds, value: e.target.valueAsNumber })}
          onBlur={autoSave.flush}
        />
      }
    />
  )
}

const SOURCE_ROWS: [SourceKind, string][] = [['slide', 'Slide'], ['testo', 'Documenti'], ['immagine', 'Immagini']]

/** Modalità e uso proposti nell'import per ogni tipo di file; la guida si sceglie lì. */
export function SourceDefaultsSection() {
  const [defaults, setDefaults] = useSourceDefaults()
  const set = (kind: SourceKind, change: Partial<SourceDefault>) => setDefaults({ ...defaults, [kind]: { ...defaults[kind], ...change } })
  return (
    <SettingsGroup
      id="fonti"
      title="Fonti"
      description="Opzioni predefinite proposte quando carichi i file di una lezione. Documenti sono i PDF verticali e i file Word, TXT e MD; per Word, TXT e MD si usa sempre solo il testo, quindi lì conta solo “Come usarla”."
    >
      <SettingsMatrix
        rowHeaderLabel="Tipo di file"
        columnGroups={[
          {
            id: 'extract',
            label: 'Cosa usare',
            columns: [
              { key: 'testo', label: 'Testo' },
              { key: 'immagini', label: 'Testo e immagini' },
              { key: 'solo_immagini', label: 'Solo immagini' },
            ],
          },
          {
            id: 'use',
            label: 'Come usarla',
            columns: [
              { key: 'guida', label: 'Guida' },
              { key: 'contesto', label: 'Contesto' },
              { key: 'integra', label: 'Integra' },
            ],
          },
        ]}
        rows={SOURCE_ROWS.map(([kind, label]) => ({
          id: kind,
          label,
          testId: `source-default-${kind}`,
          cells: {
            extract: (
              <ExtractOptions
                className="grid w-[9.75rem] grid-cols-3 justify-items-center sm:w-[11.25rem]"
                value={defaults[kind].estrai}
                onChange={estrai => set(kind, { estrai })}
              />
            ),
            use: (
              <UseOptions
                className="grid w-[9.75rem] grid-cols-3 justify-items-center sm:w-[11.25rem]"
                value={defaults[kind].uso}
                off={defaults[kind].estrai === 'solo_immagini' ? 'Solo immagini: nessun testo da usare' : null}
                unavailable={{ guida: 'La guida si sceglie nell’import' }}
                onChange={uso => uso !== 'guida' && set(kind, { uso })}
              />
            ),
          },
        }))}
      />
    </SettingsGroup>
  )
}

export function SpeedSection({ settings }: { settings: Settings }) {
  const saveRewrite = useSaveRewrite()
  const parallel = (settings.rewrite?.context_mode ?? 'macro') === 'macro'
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)

  function toggle(next: boolean) {
    setStatus('saving')
    setError(null)
    saveRewrite.mutate(
      { context_mode: next ? 'macro' : 'all' },
      {
        onSuccess: () => {
          setStatus('saved')
          setTimeout(() => setStatus((s) => (s === 'saved' ? 'idle' : s)), 1500)
        },
        onError: (err) => {
          setStatus('error')
          setError(err instanceof Error ? err.message : 'Salvataggio non riuscito.')
        },
      },
    )
  }

  return (
    <SettingsGroup id="velocita" title="Velocità">
      <SettingsSwitch
        id="rewrite-parallel"
        testId="toggle-parallel-work"
        label="Lavora in parallelo"
        info="Quando è attivo, RT elabora in parallelo le macro-sezioni della rielaborazione, legge più pagine delle fonti insieme, verifica le unità in parallelo ed esegue più job contemporaneamente. Disattivalo per passare alla rielaborazione sequenziale con tutto il contesto precedente."
        checked={parallel}
        disabled={saveRewrite.isPending}
        onChange={toggle}
        status={{ status, error, retry: () => toggle(parallel) }}
      />
    </SettingsGroup>
  )
}

export function SpendLimitSection({ settings }: { settings: Settings }) {
  const save = useGeneralPreference()
  const initial = settings.preferences?.soglia_spesa_lezione_usd ?? null
  const [draft, setDraft] = useState<{ base: number | null; value: string } | null>(null)
  const text = draft?.base === initial ? draft.value : (initial?.toString() ?? '')
  const parsed = Number(text.trim().replace(',', '.'))
  const value = text.trim() === '' ? null : parsed
  const valid = value === null || (/^\d*[.,]?\d+$/.test(text.trim()) && Number.isFinite(value) && value > 0)
  const autoSave = useAutoSave(save, value, {
    initial,
    enabled: valid,
    manual: true,
    serialize: (next) => ({ soglia_spesa_lezione_usd: next }),
  })
  return (
    <SettingsGroup id="soglia-di-spesa" title="Spesa">
      <SettingsRow
        label="Soglia di spesa per lezione (USD)"
        htmlFor="pref-soglia-spesa"
        info="Vale per l’elaborazione in coda e le sue fasi. Svuota il campo per disattivarla."
        status={autoSave}
        control={
          <Input
            id="pref-soglia-spesa"
            className="w-full @sm:w-36"
            inputMode="decimal"
            placeholder="Disattivata"
            value={text}
            aria-invalid={!valid}
            onChange={(e) => setDraft({ base: initial, value: e.target.value })}
            onBlur={autoSave.flush}
            onKeyDown={(e) => { if (e.key === 'Enter') autoSave.flush() }}
          />
        }
      />
    </SettingsGroup>
  )
}

/** Minuti o parole al minuto: si salva uscendo dal campo, dentro i limiti. */
function NumberPreference({ id, name, fallback, min, max, step = 1, unit, label, info }: {
  id: string; name: string; fallback: number; min: number; max: number; step?: number; unit: string; label: string; info?: string
}) {
  const [value, setValue] = usePreference(name, fallback)
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = Number(draft)
    setDraft(null)
    if (Number.isFinite(n) && draft.trim() !== '') setValue(Math.min(max, Math.max(min, Math.round(n))))
  }
  return (
    <SettingsRow
      label={label}
      info={info}
      htmlFor={id}
      control={
        <span className="flex items-center gap-2">
          <Input id={id} type="number" min={min} max={max} step={step} className="w-full @sm:w-24"
            value={draft ?? String(value)} onChange={e => setDraft(e.target.value)} onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
          <span className="shrink-0 text-meta text-muted-foreground">{unit}</span>
        </span>
      }
    />
  )
}

/** Tempo di studio misurato su tutte le lezioni, con le medie e il tuo ritmo. */
function StudyTimesRow() {
  const times = useStudyTimes().data
  if (!times || (times.seconds ?? 0) < 60) return null
  const t = timeAverages(times)
  const parts = [
    t.perLesson && `${t.perLesson} a lezione`,
    t.perUnit && `${t.perUnit} a unità`,
    times.wpm != null && `${Math.round(times.wpm)} parole/min`,
  ].filter(Boolean)
  return (
    <SettingsRow label="Il tuo tempo di studio" testId="pref-study-times"
      info="Tempo misurato davvero su tutte le lezioni, lo stesso delle stime della bussola. Il ritmo è la mediana delle unità studiate."
      control={<span className="text-right text-meta tabular-nums text-muted-foreground"><b className="font-semibold text-foreground">{t.total}</b>{parts.length ? ` · ${parts.join(' · ')}` : ''}</span>} />
  )
}

/** Sessioni di studio della bussola: stime dei tempi, sessione veloce, pausa e avvisi di fine pausa. */
function StudySessionsSection() {
  const [sound, setSound] = usePreference('study.pausa-suono', true)
  const [flag, setFlag] = usePreference('study.bandierina-sessione', true)
  const [zenCount, setZenCount] = usePreference('study.zen-unita-alla-pausa', true)
  const [zenReady, setZenReady] = usePreference('study.zen-avviso-pausa', true)
  const [dynamic, setDynamic] = usePreference('study.stime-dinamiche', true)
  return (
    <SettingsGroup id="sessioni" title="Sessioni e pause">
      <StudyTimesRow />
      <SettingsSwitch id="pref-study-stime-dinamiche" label="Usa stime dinamiche"
        info="Acceso: le stime partono dalla velocità di studio e poi seguono il tuo ritmo misurato, generale e di ogni lezione. Spento: usano solo la velocità di studio."
        checked={dynamic} onChange={setDynamic} />
      <NumberPreference id="pref-study-velocita" name="study.velocita-lettura" fallback={180} min={15} max={600} step={5} unit="parole/min"
        label="Velocità di studio per le stime"
        info={dynamic ? 'Con le stime dinamiche serve solo finché RT non ha abbastanza tempi tuoi: dopo 8 unità lette in 2 lezioni usa il tuo ritmo, e in ogni lezione sempre di più il ritmo di quella lezione.' : 'Le stime usano solo questa velocità.'} />
      <NumberPreference id="pref-study-sessione" name="study.sessione-minuti" fallback={45} min={10} max={240} step={5} unit="min"
        label="Durata della sessione veloce"
        info="L’icona del mirino nella bussola fissa una sessione di circa questi minuti, dalla prima unità da fare." />
      <NumberPreference id="pref-study-pausa" name="study.pausa-minuti" fallback={10} min={0} max={180} unit="min"
        label="Pausa di base"
        info="La pausa che compare in fondo a ogni nuova sessione; 0 = senza pausa." />
      <SettingsSwitch id="pref-study-bandierina-sessione" label="Bandierina di fine sessione"
        info="Nella barra delle unità dello Studio, dopo l’ultima unità della sessione. Diventa gialla con la bussola quando la pausa è pronta."
        checked={flag} onChange={setFlag} />
      <SettingsSwitch id="pref-study-zen-unita-pausa" label="Unità alla pausa nella modalità zen"
        info="Nella barra zen, accanto allo stato: quante unità mancano alla pausa."
        checked={zenCount} onChange={setZenCount} />
      <SettingsSwitch id="pref-study-zen-avviso-pausa" label="Avviso di pausa pronta nella modalità zen"
        info="Quando la bussola diventa gialla la bandierina della barra zen diventa gialla: un clic apre la bussola."
        checked={zenReady} onChange={setZenReady} />
      <SettingsSwitch id="pref-study-pausa-suono" label="Suono a fine pausa" checked={sound} onChange={setSound} />
    </SettingsGroup>
  )
}
