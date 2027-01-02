import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { api, unwrap, type Schemas } from './client'
import { imageKeys } from './images'
import { formData } from './jobStatus'
import { recallKeys } from './recall'

/** Stampa della lavagna lasciata nel testo di un'unità. */
export type Stamp = Schemas['Stamp']
export type StampData = Omit<Stamp, 'id' | 'image' | 'dark'> & { elements: unknown[] }
export type StampFiles = { data: StampData; light: Blob; dark: Blob }

const path = (lesson_id: number, stamp_id: string) => ({ path: { lesson_id, stamp_id } })

export const stampUrl = (lessonId: number, stamp: Stamp) => `/api/v1/lessons/${lessonId}/assets/images/${encodeURIComponent(stamp.image)}`
export const darkStampUrl = (lessonId: number, stamp: Stamp) => `/api/v1/lessons/${lessonId}/board/files/${stamp.dark}`

type Study = Schemas['StudyLesson']

/** Lo Studio aperto si aggiorna subito; l'elenco dei media si rilegge. */
function patch(client: QueryClient, lessonId: number, unitId: string, change: (stamps: Stamp[]) => Stamp[]) {
  client.setQueryData<Study>(recallKeys.study(lessonId), (study) => study && {
    ...study, units: study.units.map((unit) => unit.id === unitId ? { ...unit, stamps: change(unit.stamps ?? []) } : unit),
  })
  void client.invalidateQueries({ queryKey: imageKeys.list(lessonId) })
}

export function useSaveStamp(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, files: { data, light, dark } }: { id?: string; files: StampFiles }) => {
      const body = formData({ data: new Blob([JSON.stringify(data)], { type: 'application/json' }), light, dark }) as never
      return unwrap(id
        ? api.PUT('/api/v1/lessons/{lesson_id}/stamps/{stamp_id}', { params: path(lessonId, id), body })
        : api.POST('/api/v1/lessons/{lesson_id}/stamps', { params: { path: { lesson_id: lessonId } }, body }))
    },
    onSuccess: (stamp) => patch(client, lessonId, stamp.unit_id, (stamps) =>
      stamps.some((s) => s.id === stamp.id) ? stamps.map((s) => s.id === stamp.id ? stamp : s) : [...stamps, stamp]),
  })
}

export const stampElements = async (lessonId: number, id: string) =>
  (await unwrap(api.GET('/api/v1/lessons/{lesson_id}/stamps/{stamp_id}', { params: path(lessonId, id) }))).elements as unknown[]

/** Toglie la stampa e restituisce tutto quello che serve a rimetterla. */
export function useRemoveStamp(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (stamp: Stamp): Promise<StampFiles> => {
      const read = async (url: string) => {
        const response = await fetch(url)
        if (!response.ok) throw new Error('La stampa non si legge: riprova.')
        return response.blob()
      }
      const [elements, light] = await Promise.all([stampElements(lessonId, stamp.id), read(stampUrl(lessonId, stamp))])
      const dark = await read(darkStampUrl(lessonId, stamp)).catch(() => light)
      await unwrap(api.DELETE('/api/v1/lessons/{lesson_id}/stamps/{stamp_id}', { params: path(lessonId, stamp.id) }))
      const { id: _id, image: _image, dark: _dark, ...place } = stamp
      return { data: { ...place, elements }, light, dark }
    },
    onSuccess: (_files, stamp) => patch(client, lessonId, stamp.unit_id, (stamps) => stamps.filter((s) => s.id !== stamp.id)),
  })
}
