import { BookOpen } from 'lucide-react'
import { useState } from 'react'

import { timeAverages, useStudyTimes } from '@/api/studySessions'
import { commandShortcut, editorCommands, shortcutLabel, type ShortcutPreferences } from '@/components/lesson/markdownShortcuts'
import { IrlenRow, PanelChoice, PanelRange, PanelRow, PanelSection, PanelSelect, PanelSwitch, ScreenSettings, TextRows } from '@/components/shell/ScreenSettings'
import { IconButton } from '@/components/ui/icon-button'
import { openGuide } from '@/lib/guide'
import { usePreference, useSliderPreference } from '@/lib/preferences'
import { useHighlighterPrefs, useRsvpPrefs, useZenPrefs } from '@/lib/studyPrefs'
import { useTimerView } from '@/lib/studyTimerView'
import { useScreenText } from '@/lib/studyText'
import { IrlenWarningModal } from './IrlenWarningModal'
import { TimerRows } from './StudyTimerSettings'
import { useFloatingBoard, useStudyBoardPosition, useStudyMinute, useStudySplitContent } from './studyView'

const SPLIT_CONTENTS = [['last', "Come l'ultima volta"], ['board', 'Lavagna'], ['unit', "Media dell'unità"], ['lesson', 'Media della lezione']] as const
const BOARD_POSITIONS = [['vertical', 'Sopra'], ['horizontal', 'A destra']] as const

const minutes = (value: number) => value >= 60 ? `${Math.floor(value / 60)} h${value % 60 ? ` ${value % 60} min` : ''}` : `${value} min`

/** Impostazioni dello Studio: unità, sessione, bussola e testo di questa schermata. */
export function StudySettingsPanel({ onClose }: { onClose: () => void }) {
  const text = useScreenText('studio')
  const [zen, setZen] = useZenPrefs()
  const [mediaOpen, saveMediaOpen] = usePreference('study.media-aperti', false)
  // La zen ha i suoi media: cambiando qui quelli dello Studio, i suoi restano com'erano.
  const setMediaOpen = (on: boolean) => { setZen({ mediaOpen: zen.mediaOpen }); saveMediaOpen(on) }
  const [minute, setMinute] = useStudyMinute()
  const [board, setBoard] = useStudyBoardPosition()
  const [split, setSplit] = useStudySplitContent()
  const [floating, setFloating] = useFloatingBoard()
  const [recall, setRecall] = usePreference('study.ora-dillo-tu', false)
  const [highlighter, setHighlighter] = useHighlighterPrefs()
  const [playerFollows, setPlayerFollows] = usePreference('study.player-follows-unit', true)
  const [session, setSession] = useSliderPreference('study.sessione-minuti', 45)
  const [pause, setPause] = useSliderPreference('study.pausa-minuti', 10)
  const [flag, setFlag] = usePreference('study.bandierina-sessione', true)
  const [sound, setSound] = usePreference('study.pausa-suono', true)
  const [fromPredictions, setFromPredictions] = usePreference('study.parti-da-previsioni', true)
  const [dynamic, setDynamic] = usePreference('study.stime-dinamiche', true)
  const [speed, setSpeed] = useSliderPreference('study.velocita-lettura', 180)
  const [timer, setTimer, resetTimer] = useTimerView('studio')
  const reset = () => {
    text.reset(); resetTimer(); setMediaOpen(false); setMinute(true); setBoard('vertical'); setSplit('last'); setFloating(false); setRecall(false)
    setHighlighter({ ...highlighter, arrows: true }); setPlayerFollows(true); setSession(45); setPause(10)
    setFlag(true); setSound(true); setFromPredictions(true); setDynamic(true); setSpeed(180)
  }
  return <ScreenSettings title="Impostazioni dello Studio" testId="study-settings" onClose={onClose} onReset={reset}>
    <PanelSection title="Unità">
      <PanelSwitch id="study-media-aperti" label="Media sempre aperti" checked={mediaOpen} onChange={setMediaOpen}
        info="Le immagini dell'unità si aprono da sole sotto il titolo. Spento, restano dietro la graffetta (tasto M)." />
      <PanelSwitch id="study-minuto" label="Minuto sotto il titolo" checked={minute} onChange={setMinute} />
      <PanelSelect id="study-split-content" label="Vista divisa" value={split} options={SPLIT_CONTENTS} onChange={setSplit} />
      <PanelChoice label="Posizione della vista divisa" testId="study-board-position" value={board} options={BOARD_POSITIONS} onChange={setBoard} />
      <PanelSwitch id="study-lavagna-flottante" label="Lavagna flottante" checked={floating} onChange={setFloating}
          info="La lavagna sta accanto al paragrafo, e il testo le gira intorno. Vale anche nella modalità zen." />
      <PanelSwitch id="study-ora-dillo-tu" label="«Ora dillo tu» a fine unità" checked={recall} onChange={setRecall}
        info="A fine unità racconti a memoria cosa ricordi. RT lo confronta con il testo e, se l’avevi fatta, con la previsione della prima pagina." />
      <PanelSwitch id="study-arrows" label="Frecce ← → tra le unità" checked={highlighter.arrows} onChange={arrows => setHighlighter({ ...highlighter, arrows })} info="Vale anche nella modalità zen." />
      <PanelSwitch id="study-player-follows" label="Il player segue l'unità" checked={playerFollows} onChange={setPlayerFollows} info="Vale anche nella modalità zen." />
    </PanelSection>
    <TimerRows view={timer} onChange={setTimer} prefix="study" />
    <PanelSection title="Sessione">
      <PanelRange id="study-sessione" label="Sessione veloce" min={10} max={240} step={5} value={session} text={minutes(session)} onChange={setSession}
        info="L’icona del mirino nella bussola fissa una sessione di circa questi minuti, dalla prima unità da fare." />
      <PanelRange id="study-pausa" label="Pausa di base" min={0} max={180} step={5} value={pause} text={pause ? minutes(pause) : 'Senza pausa'} onChange={setPause}
        info="La pausa che compare in fondo a ogni nuova sessione." />
      <PanelSwitch id="study-bandierina" label="Bandierina di fine sessione" checked={flag} onChange={setFlag}
        info="Nella barra delle unità, dopo l’ultima unità della sessione. Diventa gialla con la bussola quando la pausa è pronta." />
      <PanelSwitch id="study-pausa-suono" label="Suono a fine pausa" checked={sound} onChange={setSound} />
    </PanelSection>
    <PanelSection title="Bussola">
      <PanelSwitch id="study-parti-da-previsioni" label="Inizia dalle previsioni" checked={fromPredictions} onChange={setFromPredictions}
        info="Se tutte le unità della lezione sono ancora «Da imparare», lo Studio si apre sulla pagina delle previsioni. Spento, parte dalla prima unità." />
      <PanelSwitch id="study-stime-dinamiche" label="Usa stime dinamiche" checked={dynamic} onChange={setDynamic}
        info="Acceso: le stime partono dalla velocità di studio e poi seguono il tuo ritmo misurato, generale e di ogni lezione. Spento: usano solo la velocità di studio." />
      <PanelRange id="study-velocita" label="Velocità di studio" min={15} max={600} step={5} value={speed} text={`${speed} parole/min`} onChange={setSpeed}
        info={dynamic ? 'Con le stime dinamiche serve finché RT non ha abbastanza tempi tuoi: dopo 8 unità lette in 2 lezioni usa il tuo ritmo.' : 'Le stime usano solo questa velocità.'} />
      <StudyTimes />
    </PanelSection>
    <TextRows text={text} prefix="study" />
  </ScreenSettings>
}

/** Tempo di studio misurato su tutte le lezioni, con le medie e il ritmo. */
function StudyTimes() {
  const times = useStudyTimes().data
  if (!times || (times.seconds ?? 0) < 60) return null
  const t = timeAverages(times)
  const parts = [t.perLesson && `${t.perLesson} a lezione`, t.perUnit && `${t.perUnit} a unità`, times.wpm != null && `${Math.round(times.wpm)} parole/min`].filter(Boolean)
  return <PanelRow setting="Il tuo tempo di studio">
    <div className="flex items-baseline justify-between gap-3" data-testid="study-times">
      <span>Il tuo tempo di studio</span><b className="font-semibold tabular-nums">{t.total}</b>
    </div>
    {parts.length > 0 && <span className="text-meta tabular-nums text-muted-foreground">{parts.join(' · ')}</span>}
  </PanelRow>
}

/** Impostazioni della modalità zen, con i tasti che sostituiscono i pulsanti che in zen non ci sono. */
export function ZenSettingsPanel({ onClose, hasNonYellowHighlight }: { onClose: () => void; hasNonYellowHighlight?: boolean }) {
  const text = useScreenText('zen')
  const [zen, setZen, resetZen] = useZenPrefs()
  const [rsvp, setRsvp] = useRsvpPrefs()
  const [floating, setFloating] = useFloatingBoard()
  const [count, setCount] = usePreference('study.zen-unita-alla-pausa', true)
  const [ready, setReady] = usePreference('study.zen-avviso-pausa', true)
  const [prediction, setPrediction] = usePreference('study.previsione-in-zen', true)
  const [warning, setWarning] = useState(false)
  const [timer, setTimer, resetTimer] = useTimerView('zen')
  const reset = () => {
    text.reset(); resetTimer(); resetZen(); setRsvp({ ...rsvp, zenStatusPinned: true }); setCount(true); setReady(true); setPrediction(true); setFloating(false)
  }
  return <>
    <ScreenSettings title="Impostazioni zen" testId="zen-settings" onClose={onClose} onReset={reset}>
      <PanelSection title="Concentrazione">
        <IrlenRow prefix="zen" value={zen.irlen} onChange={irlen => {
          if (irlen !== null && zen.irlen === null && rsvp.irlenHighlightWarning && hasNonYellowHighlight) setWarning(true)
          setZen({ irlen })
        }} />
        <PanelSwitch preview id="zen-paragrafo" label="Solo il paragrafo che leggi" checked={zen.focusParagraph} onChange={focusParagraph => setZen({ focusParagraph })}
          info="Il resto del testo si attenua. Il paragrafo segue lo scorrimento, oppure il mouse." />
        <PanelSwitch id="zen-barra" label="Nascondi la barra mentre leggi" checked={zen.hideBar} onChange={hideBar => setZen({ hideBar })}
          info="Spariscono anche stato, bandierina e timer, che di solito restano. Tornano portando il mouse in alto." />
      </PanelSection>
      <PanelSection title="Barra">
        <PanelSwitch id="zen-status-pinned" label="Stato dell'unità sempre visibile" checked={rsvp.zenStatusPinned} disabled={zen.hideBar} onChange={zenStatusPinned => setRsvp({ ...rsvp, zenStatusPinned })} />
        <PanelSwitch id="zen-unita-pausa" label="Unità alla pausa" checked={count} onChange={setCount} info="Accanto allo stato: quante unità mancano alla pausa." />
        <PanelSwitch id="zen-avviso-pausa" label="Avviso di pausa pronta" checked={ready} onChange={setReady} info="La bandierina diventa gialla: un clic apre la bussola." />
      </PanelSection>
      <PanelSection title="Unità">
        <PanelSwitch id="zen-media-aperti" label="Media sempre aperti" checked={zen.mediaOpen} onChange={mediaOpen => setZen({ mediaOpen })} />
        <PanelChoice label="Lavagna" testId="zen-board-position" value={zen.board} options={BOARD_POSITIONS} onChange={board => setZen({ board })} />
        <PanelSwitch id="zen-lavagna-flottante" label="Lavagna flottante" checked={floating} onChange={setFloating}
          info="La lavagna sta accanto al paragrafo, e il testo le gira intorno. Vale anche nello Studio." />
        <PanelSwitch id="zen-previsione" label="Previsione accanto al titolo" checked={prediction} onChange={setPrediction} />
      </PanelSection>
      <TimerRows view={timer} onChange={setTimer} prefix="zen" canHideIcon />
      <TextRows text={text} prefix="zen" />
      <ZenShortcuts />
    </ScreenSettings>
    <IrlenWarningModal open={warning} onClose={() => setWarning(false)}
      onDismiss={(dontShowAgain) => { if (dontShowAgain) setRsvp({ ...rsvp, irlenHighlightWarning: false }) }} />
  </>
}

const KEYS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ['Unità', [
    ['←  →', 'Unità prima o dopo'],
    ['@study-prev-unit  @study-next-unit', 'Unità prima o dopo, anche col player'],
    ['S', 'Stato successivo'],
    ['D', 'Domande'],
    ['M', 'Immagini'],
    ['⇧M', 'Lavagna'],
    ['B', 'Bussola'],
  ]],
  ['Testo', [
    ['E', 'Evidenziatore'],
    ['⇧E', 'Colore successivo'],
    ['G', 'Gomma'],
    ['+  −', 'Dimensione'],
    ['⇧←  ⇧→', 'Seleziona più unità'],
    ['#Mod-a', "Seleziona l'unità"],
    ['@study-copy-unit-markdown', "Copia l'unità"],
    ['@study-copy-unit-keywords', 'Copia le keywords'],
  ]],
  ['Strumenti', [
    ['C', 'Chat'],
    ['L', 'Lettura veloce'],
    ['P', 'Player audio'],
    ['Spazio', 'Ferma o riprende il player'],
    ['T', 'Timer'],
    ['Z', 'Esce dalla zen'],
    ['Esc', 'Chiude, poi esce dalla zen'],
  ]],
]

/** Tutti i tasti della zen in una tabella; quelli personalizzabili mostrano la scelta dell'utente. */
function ZenShortcuts() {
  const [custom] = usePreference<ShortcutPreferences>('editor.shortcuts', {})
  const keys = (value: string) => value.split('  ').map(key => {
    if (key.startsWith('#')) return shortcutLabel(key.slice(1))
    if (!key.startsWith('@')) return key
    const command = editorCommands.find(c => c.id === key.slice(1))
    return shortcutLabel(command ? commandShortcut(command, custom) : null)
  })
  return <section aria-label="Scorciatoie" data-testid="zen-shortcuts">
    <div className="rt-screen-settings-head flex items-center justify-between pl-4 pr-2 pt-3">
      <h3 className="text-meta font-semibold text-muted-foreground">Scorciatoie</h3>
      <IconButton label="Tutte le scorciatoie nella Guida" icon={BookOpen} className="[&_svg]:size-4" onClick={() => openGuide('scorciatoie#studio')} data-testid="zen-shortcuts-info" />
    </div>
    <div className="rt-screen-settings-head px-4">
      <table className="w-full text-meta">
        {KEYS.map(([group, rows]) => <tbody key={group} className="border-b border-border/60 last:border-b-0 [&>tr:first-child>*]:pt-2 [&>tr:last-child>*]:pb-2">
          {rows.map(([key, action]) => <tr key={key}>
            <th scope="row" className="w-[92px] py-0.5 pr-2 text-left align-baseline font-normal">
              <span className="inline-flex flex-wrap gap-1">{keys(key).map(label => <kbd key={label} className="inline-flex h-5 min-w-5 items-center justify-center rounded border bg-background px-1 font-sans text-[11px] leading-none text-foreground">{label}</kbd>)}</span>
            </th>
            <td className="py-0.5 align-baseline text-muted-foreground">{action}</td>
          </tr>)}
        </tbody>)}
      </table>
    </div>
  </section>
}
