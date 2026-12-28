/**
 * Fine della pausa della bussola: il suono parte in qualunque pagina di RT aperta, non solo
 * nello Studio. La pausa in corso si ricorda in localStorage (il server tiene il tempo vero).
 */
const KEY = 'rt-pausa-in-corso'
export const PAUSE_EVENT = 'rt-pausa'

export type RunningPause = { lessonId: number; endsAt: string }

export function rememberPause(pause: RunningPause | null) {
  try {
    if (pause) localStorage.setItem(KEY, JSON.stringify(pause))
    else localStorage.removeItem(KEY)
  } catch { /* storage pieno o negato: niente suono fuori dallo Studio */ }
  window.dispatchEvent(new Event(PAUSE_EVENT))
}

export function runningPause(): RunningPause | null {
  try {
    const raw = localStorage.getItem(KEY)
    const value = raw ? JSON.parse(raw) as RunningPause : null
    return value && typeof value.endsAt === 'string' && typeof value.lessonId === 'number' ? value : null
  } catch {
    return null
  }
}

/** Tre rintocchi brevi con Web Audio: nessun file da caricare. */
export function playPauseEnd() {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return
  try {
    const ctx = new Ctx()
    ;[0, 0.45, 0.9].forEach((at, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = i === 2 ? 880 : 660
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at)
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.4)
      osc.connect(gain).connect(ctx.destination)
      osc.start(ctx.currentTime + at)
      osc.stop(ctx.currentTime + at + 0.42)
    })
    setTimeout(() => void ctx.close(), 1600)
  } catch { /* audio non disponibile */ }
}
