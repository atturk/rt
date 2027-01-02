import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap, type Schemas } from './client'
import { lessonKeys } from './hooks'
import { formData } from './jobStatus'
import { releaseEditor } from '@/lib/editorSession'

export type LessonImage = Schemas['LessonImage'] & {
  interactive?: boolean
  interactiveUrl?: string
}

export const imageKeys = { list: (id: number) => ['images', id] as const }

const path = (id: number) => ({ path: { lesson_id: id } })

export function useLessonImages(id: number, enabled = true) {
  return useQuery({
    enabled,
    queryKey: imageKeys.list(id),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/images', { params: path(id) })),
  })
}

export function useAddImages(id: number) {
  return useMutation({
    mutationFn: (vars: {
      files?: File[]
      selected_images?: string[] | null
      pages_only?: boolean
    }) =>
      releaseEditor(id).then(() => unwrap(
        api.POST('/api/v1/lessons/{lesson_id}/images', {
          params: path(id),
          body: { mock: false, pages_only: !!vars.pages_only },
          bodySerializer: () =>
            formData({
              files: vars.files && vars.files.length ? vars.files : null,
              selected_images: vars.selected_images && vars.selected_images.length ? vars.selected_images : null,
              pages_only: vars.pages_only ? true : null,
            }),
        }),
      )),
  })
}

/** Dopo il job add_images: rilegge immagini, documento e lezione dall'API. */
export function useRefreshImages(id: number) {
  const client = useQueryClient()
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: imageKeys.list(id) }),
      client.invalidateQueries({ queryKey: lessonKeys.all(id) }),
    ])
}

/** Caricamento diretto dall'editor: nessun job LLM, il file è già un media della lezione. */
export function uploadEditorImage(id: number, file: File, leaseToken: string) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/images', {
    params: path(id), body: { file: file.name, lease_token: leaseToken },
    bodySerializer: () => formData({ file, lease_token: leaseToken }),
  }))
}

/** Id della fonte di una pagina dei materiali ("material:<id>:<pagina>"), null per le altre immagini. */
export function materialSourceId(source?: string | null): string | null {
  const match = /^material:([^:]+):\d+$/.exec(source ?? '')
  return match ? match[1] : null
}

/** Copia una pagina dei materiali in assets/images per l'inserimento nel documento. */
export function copyMaterialPage(id: number, sourceId: string, page: number, leaseToken?: string) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/material-page', {
    params: path(id),
    body: { source_id: sourceId, page, lease_token: leaseToken },
  }))
}

/** Toglie dal documento e da placement i riferimenti alle immagini indicate. */
export function removeFromText(id: number, imageNames: string[], leaseToken?: string) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/remove-from-text', {
    params: path(id),
    body: { image_names: imageNames, lease_token: leaseToken },
  }))
}

/** Elimina immagini dalla lezione (testo, posizionamento e file); le pagine dei materiali restano. */
export function deleteMedia(id: number, imageNames: string[], updateDocument = true, leaseToken?: string) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/delete', {
    params: path(id),
    body: { names: imageNames, image_names: imageNames, update_document: updateDocument, lease_token: leaseToken },
  }))
}

/** Cambia la didascalia (testo alternativo) di un'immagine; vuota rimette quella automatica. */
export function setImageCaption(id: number, name: string, caption: string, updateDocument = true) {
  return unwrap(api.PUT('/api/v1/lessons/{lesson_id}/media/caption', {
    params: path(id),
    body: { name, caption, update_document: updateDocument },
  }))
}

/** Descrive con vision le immagini indicate (se non ancora descritte). */
export async function describeMedia(id: number, names: string[], mock = false) {
  await releaseEditor(id)
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/describe', {
    params: path(id),
    body: { names, mock },
  }))
}

/** Ritaglia un'immagine (come nuova immagine o sostituzione). */
export function cropMediaImage(
  id: number,
  imageName: string,
  rect: [number, number, number, number],
  replace: boolean = false,
  leaseToken?: string,
  updateDocument: boolean = true,
) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/media/crop', {
    params: path(id),
    body: {
      image_name: imageName,
      rect,
      replace,
      lease_token: leaseToken ?? null,
      update_document: updateDocument,
    },
  }))
}



