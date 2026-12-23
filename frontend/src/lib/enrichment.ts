import type { Element } from '@/api/enrichment'

export const KIND_LABELS: Record<Element['kind'], string> = {
  interactive: 'Interattivo',
  image: 'Immagine',
}

export const FORM_LABELS: Record<NonNullable<Element['form']>, string> = {
  grafico: 'Grafico',
  funzione: 'Funzione',
  schema: 'Schema',
  passaggi: 'Passaggi',
  simulazione: 'Simulazione',
}

export const kindLabel = (kind: Element['kind']) => KIND_LABELS[kind] ?? 'Interattivo'
export const formLabel = (form: Element['form']) => (form ? FORM_LABELS[form] : null)
export const assetUrl = (lessonId: number, path: string) => `/api/v1/lessons/${lessonId}/${path}`
