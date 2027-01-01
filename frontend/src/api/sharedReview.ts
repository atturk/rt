import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { itemKey, type SavedReview } from '@/lib/questionPool'
import { api, unwrap, type Schemas } from './client'

export type SharedReview = Omit<Schemas['SharedReview'], 'review'> & { review?: SavedReview | null }

const CLIENT_KEY = 'rt-ripasso-pagina'
// crypto.randomUUID manca sul tablet in rete locale (http).
const randomId = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
export const newReviewId = randomId

/** Questa finestra: resta la stessa ricaricando la pagina. */
export function reviewClient(): string {
  try {
    const saved = sessionStorage.getItem(CLIENT_KEY)
    if (saved) return saved
    const id = randomId()
    sessionStorage.setItem(CLIENT_KEY, id)
    return id
  } catch { return 'senza-memoria' }
}

/** Il ripasso salvato in RT; il canale live (liveUpdates.ts) lo fa rileggere quando un'altra pagina va avanti. */
export function useSharedReview(scope: string) {
  return useQuery({
    queryKey: ['review', scope],
    queryFn: () => unwrap(api.GET('/api/v1/recall/review', { params: { query: { scope } } })) as Promise<SharedReview>,
    refetchOnMount: 'always', staleTime: 0, retry: false,
  })
}

const save = (scope: string, base: number, review: SavedReview | null) =>
  unwrap(api.PUT('/api/v1/recall/review', { params: { query: { scope } }, body: { client: reviewClient(), base, review } })) as Promise<SharedReview>

const reviewKeys = (review: SavedReview | null | undefined) => review?.pool.queue.map(itemKey) ?? []
const content = (review: SavedReview) => JSON.stringify([review.id, review.pool, review.filters, review.selected, review.reviewed, review.rounds ?? null, review.evaluating ?? null])

/**
 * Tiene uguali il ripasso aperto qui e quello salvato in RT. Ogni passo si invia, uno alla volta; se
 * un altro dispositivo è più avanti si riparte da lui, senza riproporre le domande finite qui.
 */
export function useReviewSync({ scope, remote, review, follows, adopt }: {
  scope: string
  remote: SharedReview | undefined
  /** Ripasso da salvare, null mentre si prepara o si sceglie dai filtri. */
  review: SavedReview | null
  /** È lo stesso ripasso di questa pagina? */
  follows: (review: SavedReview) => boolean
  /** Riparte dal ripasso di un altro dispositivo; `done`: domande finite qui nel frattempo. */
  adopt: (review: SavedReview, done: string[]) => void
}) {
  const on = useRef({ follows, adopt, latest: review })
  useEffect(() => { on.current = { follows, adopt, latest: review ?? on.current.latest } })
  /** Ultima versione comune con RT. */
  const sync = useRef({
    rev: remote?.rev ?? 0, id: remote?.review?.id, text: remote?.review ? content(remote.review) : '', keys: reviewKeys(remote?.review),
    sent: '', wanted: undefined as SavedReview | null | undefined, sending: false,
  }).current

  // Le domande appena scelte qui prendono invece il posto di quelle dell'altro dispositivo.
  const joins = (next: SavedReview) => {
    const { latest } = on.current
    return (!latest || sync.id === undefined || latest.id === sync.id) && on.current.follows(next)
  }

  const receive = (next: SavedReview) => {
    const { latest } = on.current
    const mine = new Set(reviewKeys(latest))
    const done = latest?.id === sync.id && latest?.id === next.id ? sync.keys.filter(key => !mine.has(key)) : []
    Object.assign(sync, { id: next.id, text: content(next), keys: reviewKeys(next), sent: '', wanted: undefined })
    on.current.adopt(next, done)
  }

  const send = async (next: SavedReview | null) => {
    sync.wanted = next
    if (sync.sending) return
    sync.sending = true
    try {
      while (sync.wanted !== undefined) {
        const sent: SavedReview | null = sync.wanted
        sync.wanted = undefined
        const answer = await save(scope, sync.rev, sent)
        if (answer.rev <= sync.rev) { // Nel frattempo è già arrivata quella versione, o una più nuova.
          if (!answer.accepted && answer.review && content(answer.review) !== sync.text) sync.wanted ??= sent
          continue
        }
        sync.rev = answer.rev
        if (answer.accepted) Object.assign(sync, { id: sent?.id, text: sent ? content(sent) : '', keys: reviewKeys(sent) })
        else if (sent && answer.review) {
          if (joins(answer.review)) receive(answer.review)
          else sync.wanted ??= sent
        }
      }
    } catch {
      sync.text = '' // Il prossimo passo lo riprova; le risposte sono già salvate.
    } finally {
      sync.sending = false
    }
  }

  useEffect(() => {
    if (!review) return
    const text = content(review)
    if (text === sync.text || text === sync.sent) return
    sync.sent = text
    void send(review)
  })

  useEffect(() => {
    // Quello salvato da qui lo conferma la risposta all'invio.
    if (!remote || remote.rev <= sync.rev || remote.client === reviewClient()) return
    sync.rev = remote.rev
    if (remote.review && joins(remote.review)) receive(remote.review)
  }, [remote]) // oxlint-disable-line react-hooks/exhaustive-deps -- solo quando RT manda una versione nuova

  return { close: () => void send(null) }
}
