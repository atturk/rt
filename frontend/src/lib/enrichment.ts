import type { Element } from '@/api/enrichment'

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
  return ideaFamily(element.kind) === 'interactive' && form ? `${base} · ${form}` : base
}

/** Tooltip dell'idea: concept se presente, altrimenti description. */
export function ideaTooltip(element: Pick<IdeaFields, 'concept' | 'description'>): string {
  const concept = element.concept?.trim()
  return concept || element.description
}

export const assetUrl = (lessonId: number, path: string) => `/api/v1/lessons/${lessonId}/${path}`
