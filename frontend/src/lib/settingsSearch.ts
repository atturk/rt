/** Indice delle singole voci delle Impostazioni per la ricerca. Le sezioni non aperte non sono nella
 * pagina, quindi l'elenco è scritto qui; settingsSearch.test.tsx controlla che segua le pagine vere. */
import { normalizeText } from './lessonSearch'
import type { SETTINGS_SECTIONS } from './settings'

export type SettingsPath = (typeof SETTINGS_SECTIONS)[number]['path']
/** Dove la voce esiste: finestra dell'app, app sul Mac, app con i comandi di sistema, solo browser. */
export type SettingsPlace = 'app' | 'mac' | 'desktop' | 'web'
export type SettingsEntry = {
  section: SettingsPath
  label: string
  /** Gruppo o riga espandibile che contiene la voce: si apre e, se la voce ora non c'è, ci si ferma lì. */
  anchor?: string
  /** Altre parole con cui cercarla. */
  words?: string
  place?: SettingsPlace
}
type Item = string | [label: string, words?: string, place?: SettingsPlace]

function group(section: SettingsPath, anchor: string | undefined, items: Item[]): SettingsEntry[] {
  return items.map((item) => {
    const [label, words, place] = typeof item === 'string' ? [item] : item
    return { section, anchor, label, words, place }
  })
}

export const SETTINGS_ENTRIES: SettingsEntry[] = [
  ...group('aspetto', 'aspetto', [
    ['Tema', 'chiaro scuro sistema notte dark'], ['Idee nel testo', 'arricchimento segnaposto'],
    ['Proposte nel testo', 'arricchimento'], ['Sfondo dei gruppi in Lezioni', 'colori grigi elenco'],
    ['Zoom', 'ingrandisci dimensione', 'app'],
  ]),
  ...group('aspetto', 'testo-studio', [
    ['Font', 'carattere'], ['Dimensione', 'testo grande piccolo carattere'], ["Il player segue l'unità", 'audio'],
    ["Media dell'unità sempre aperti", 'immagini'], ['Frecce ← → tra le unità', 'tastiera'],
    ['Inizia dalle previsioni', 'bussola'], ['Previsione nella modalità zen', 'bussola'],
    ['«Ora dillo tu» a fine unità', 'richiamo'],
  ]),
  ...group('aspetto', 'sessioni', [
    ['Il tuo tempo di studio', 'statistiche ritmo'], ['Usa stime dinamiche', 'bussola tempi'],
    ['Velocità di studio per le stime', 'parole al minuto bussola'], ['Durata della sessione veloce', 'minuti bussola mirino'],
    ['Pausa di base', 'minuti bussola'], ['Bandierina di fine sessione', 'bussola'],
    'Unità alla pausa nella modalità zen', ['Avviso di pausa pronta nella modalità zen', 'bussola'], ['Suono a fine pausa', 'audio notifica'],
  ]),
  ...group('aspetto', 'stati-unita', [['Stati delle unità', 'appresa ignorata da imparare personalizzati salta in studio']]),
  ...group('aspetto', 'copia', [['Grassetto', 'copia formattazione'], ['Corsivo', 'copia formattazione'], ['Evidenziazioni', 'copia formattazione'], ['Colore del testo', 'copia formattazione']]),
  ...group('aspetto', 'pdf', [['Logo e QR di RT («Rielaborato con RT») nella prima pagina', 'pdf esportati']]),
  ...group('aspetto', 'file-salvati', [['Mostra i file appena salvati', 'finder esplora file download', 'app']]),
  ...group('aspetto', 'lettura-veloce', [
    ['Velocità (parole/min)', 'lettura veloce rsvp'], ['Lettera di fuoco', 'lettura veloce'], ['Pausa dopo la frase (ms)', 'lettura veloce'],
    ['Parti subito dalla parola selezionata', 'lettura veloce'], ['Font per dislessia', 'lettura veloce carattere'], ['Suono a ogni parola', 'lettura veloce'],
  ]),
  ...group('aspetto', 'audio', [['Velocità di riproduzione', 'player audio']]),
  ...group('aspetto', 'avvio-accesso', [["Avvia RT all'accesso", 'avvio automatico login', 'mac']]),
  ...group('aspetto', 'chiusura-finestra', [['Chiudendo la finestra con la X', 'background esci chiusura', 'app']]),

  ...group('domande', 'ripasso', [['Ripasso giornaliero', 'ripasso di oggi scadenza'], ['Riepilogo a fine ripasso', 'riassunto'], ['Conferma prima di eliminare una domanda', 'cancella popup']]),
  ...group('domande', 'vote-rules', [
    ['Usa i voti per migliorare le domande', 'pollice regole'], ['Rifornisci il pool automaticamente', 'genera'],
    ['Controlla le domande prima di salvarle', 'verifica'], ['Soglia risposta corretta', 'percentuale voto'],
  ]),
  ...group('domande', 'question-types', [['Tipi personalizzati', 'nuovo tipo importa esporta json materia']]),
  ...group('domande', 'question-gallery', [['Galleria dei modelli pronti', 'tipi esempi']]),

  ...group('materie-calendario', 'subjects', [['Materie', 'elenco docenti professori'], 'Aggiungi materia']),
  ...group('materie-calendario', 'calendario', [
    ['Avviso lezioni mancanti', 'calendario'], ['Giorni nel calendario', 'sabato domenica settimana'], ['Orario del calendario', 'importa esporta settimana tipo'],
  ]),

  ...group('editor', undefined, [['Barra di formattazione', 'editor toolbar']]),

  ...group('lavorazione', 'trascrizione', [
    ['Motore', 'trascrizione macparakeet parakeet onnx server stt'], ['Base URL del server', 'trascrizione stt'],
    ['Modello', 'trascrizione stt server'], ['Chiave API (facoltativa)', 'trascrizione stt server'],
  ]),
  ...group('lavorazione', 'componenti', [['Componenti di RT', 'libreoffice chromium browser motore download pptx presentazioni']]),
  ...group('lavorazione', 'scaletta', [['Approvazione della scaletta', 'automatica timer manuale'], ['Approva da sola dopo (secondi)', 'scaletta timer']]),
  ...group('lavorazione', 'fonti', [['Fonti', 'slide pdf testo immagini guida contesto integra predefinite']]),
  ...group('lavorazione', 'arricchimento', [['Tetto globale', 'arricchimento idee limite'], ['Numero massimo', 'arricchimento idee'], ['Utilità minima (0–1)', 'arricchimento soglia']]),
  ...group('lavorazione', 'velocita', [['Lavora in parallelo', 'velocità rielaborazione job']]),
  ...group('lavorazione', 'soglia-di-spesa', [['Soglia di spesa per lezione (USD)', 'costo limite budget dollari']]),

  ...group('modelli-connessioni', 'fasi', [['Modelli per fase', 'scaletta rielaborazione verifica temperatura batch costo']]),
  ...group('modelli-connessioni', 'connessioni', [['Connessioni', 'provider openrouter google deepseek chiave api chiavi base url prezzi costi modelli']]),
  ...group('modelli-connessioni', 'route', [['Route avanzate', 'primaria secondaria alterna chiavi']]),
  ...group('modelli-connessioni', 'modelli-decisionali', [
    ['Modelli decisionali', 'classificatore mappature jev'], ['Modello condiviso', 'classificatore'], ['Connessione', 'classificatore'],
    ['Endpoint Decision API', 'classificatore'], ['Timeout (secondi)', 'classificatore'],
  ]),
  ...group('modelli-connessioni', 'prompt', [['Istruzioni dei prompt', 'testo personalizza'], ['Prompt', 'istruzioni']]),

  ...group('telegram', 'telegram', [
    ['Ricevi le notifiche su Telegram', 'bot avvisi'], ['Token del bot', 'botfather collega'], ['Collega la chat', 'collegamento bot'],
  ]),
  ...group('telegram', 'telegram-eventi', [
    ['Una lezione è pronta', 'notifica'], ['La verifica è completata', 'notifica'], ['La scaletta aspetta la tua approvazione', 'notifica'],
    ['Ci sono segnalazioni da decidere', 'notifica'], ['Una lavorazione non riesce', 'notifica errore'], ['Finisce una pausa di studio', 'notifica'],
  ]),
  ...group('telegram', 'notifiche-telegram', [['Ultime notifiche inviate', 'cronologia']]),

  ...group('accesso', 'accesso-lan', [['Stessa rete Wi‑Fi (senza Tailscale)', 'wi-fi qr telefono lan indirizzo']]),
  ...group('accesso', 'accesso-tailscale', [["Tailscale (o un'altra VPN)", 'qr telefono'], ["Indirizzo di RT per l'altro dispositivo", 'tailscale vpn']]),
  ...group('accesso', 'readonly-api', [['API di sola lettura (agenti e Open WebUI)', 'chiave agente']]),

  ...group('info-aggiornamenti', 'info', [['Versione', 'info build'], ['Cartella dati', 'percorso info'], ['Configurazione', 'cartella percorso info'], ['Canale di aggiornamento', 'beta stabile info'],
    ['Database e media in uso', 'cartella percorso info'], ['Installazione', 'cartella percorso info'], ['Python', 'versione info'], ['Sistema', 'macos windows info']]),
  ...group('info-aggiornamenti', 'aggiornamenti', [['Aggiornamenti', 'controlla scarica versione'], ['Beta', 'canale stabile versioni di prova']]),
  ...group('info-aggiornamenti', 'novita', [['Novità', 'changelog modifiche']]),
  ...group('info-aggiornamenti', 'cache', [['Spazio e cache', 'svuota disco']]),
  ...group('info-aggiornamenti', 'riconoscimenti', [['Riconoscimenti', 'licenze']]),
  ...group('info-aggiornamenti', undefined, [
    ['Configurazione guidata', 'wizard procedura iniziale'], ['Lezione di esempio', 'introduzione prova'], ['Scollega questo dispositivo', 'esci logout account', 'web'],
  ]),

  ...group('avanzate', undefined, [
    ['Apri cartella dati', 'finder', 'desktop'], ['Mostra registri', 'log', 'desktop'], ['Copia registri', 'log'], ['Salva registri', 'log'],
    ['Backup completo', 'copia dati', 'desktop'], ['Esporta tutto', 'zip lezioni backup'], ['Importa archivio o backup', 'zip ripristina', 'desktop'],
    ['Importa archivi di lezioni', 'zip ripristina', 'web'], ['Ripristina pre-aggiornamento', 'backup', 'desktop'],
    ['Diagnostica', 'controllo problemi', 'desktop'], ['Controlla permessi', 'cartelle', 'desktop'], ['Copia token', 'accesso', 'desktop'],
    ['Scollega gli altri dispositivi', 'accesso telefoni browser'], ['Apri nel browser', undefined, 'desktop'], ['Chiudi RT', 'esci ferma'],
  ]),
]

/** Tutte le parole della ricerca, senza accenti; almeno una nella voce, le altre anche nel nome della sezione. */
export function searchSettings(query: string, entries: SettingsEntry[], sectionLabel: (path: SettingsPath) => string): SettingsEntry[] {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return entries.filter((entry) => {
    const own = normalizeText(`${entry.label} ${entry.words ?? ''}`)
    const all = `${own} ${normalizeText(sectionLabel(entry.section))}`
    return terms.some((term) => own.includes(term)) && terms.every((term) => all.includes(term))
  })
}

/** Porta alla voce appena la pagina l'ha disegnata: apre i riquadri chiusi e la evidenzia per un momento.
 * Una voce che ora non c'è (es. una notifica con Telegram spento) porta al suo gruppo. */
export function revealSetting(label: string, anchor: string | undefined): () => void {
  let marked: HTMLElement | undefined
  let timer = 0
  let tries = 0
  let missing = 0
  const show = (target: HTMLElement) => {
    marked = target
    target.scrollIntoView?.({ block: 'center' })
    target.dataset.settingFound = ''
    timer = window.setTimeout(() => { delete target.dataset.settingFound }, 2000)
  }
  const look = () => {
    if (anchor) window.dispatchEvent(new CustomEvent('rt-settings-reveal', { detail: { id: anchor } }))
    const box = anchor ? document.getElementById(anchor) : document
    const row = box && [box, ...Array.from(box.querySelectorAll('[data-setting]'))]
      .find((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.setting === label)
    if (row) return show(row)
    if (box instanceof HTMLElement && ++missing > 5) return show(box)
    if (++tries < 50) timer = window.setTimeout(look, 100)
  }
  timer = window.setTimeout(look, 0)
  return () => {
    window.clearTimeout(timer)
    if (marked) delete marked.dataset.settingFound
  }
}
