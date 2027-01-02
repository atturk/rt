import type { Element } from '@/api/enrichment'

export const FORM_LABELS: Record<NonNullable<Element['form']>, string> = {
  grafico: 'Grafico',
  funzione: 'Funzione',
  schema: 'Schema',
  passaggi: 'Passaggi',
  simulazione: 'Simulazione',
}

export const formLabel = (form: Element['form']) => (form ? FORM_LABELS[form] : null)

export type IdeaFamily = 'interactive' | 'image'
export type IdeaKind = Element['kind'] | 'interactive'
export type IdeaFields = {
  kind: IdeaKind
  form?: string | null
  concept?: string | null
  description: string
}

export function ideaFamily(kind: IdeaKind): IdeaFamily {
  return kind === 'image' ? 'image' : 'interactive'
}

export const kindLabel = (kind: IdeaKind) =>
  ideaFamily(kind) === 'image' ? 'Immagine' : 'Elemento interattivo'

/** Tooltip del badge: aggiunge la forma per gli elementi interattivi se presente. */
export function ideaBadgeLabel(element: Pick<IdeaFields, 'kind' | 'form'>): string {
  const base = kindLabel(element.kind)
  const form = element.form?.trim()
  const label = form ? (FORM_LABELS as Record<string, string>)[form] ?? form : ''
  return ideaFamily(element.kind) === 'interactive' && label ? `${base} · ${label}` : base
}

/** Tooltip dell'idea: concept se presente, altrimenti description. */
export function ideaTooltip(element: Pick<IdeaFields, 'concept' | 'description'>): string {
  const concept = element.concept?.trim()
  return concept || element.description
}

/** Gli HTML sono serviti con cache «immutable»: il parametro forza la nuova versione col ponte di zoom. */
const HTML_ASSET_VERSION = 'vista1'
export const assetUrl = (lessonId: number, path: string) =>
  `/api/v1/lessons/${lessonId}/${path}${path.endsWith('.html') ? `?v=${HTML_ASSET_VERSION}` : ''}`

/** Quello che si legge con l'elemento: la didascalia scritta dall'utente, altrimenti il titolo. */
export const elementCaption = (element: { title: string; caption?: string | null }) => element.caption || element.title
