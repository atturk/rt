/**
 * Modifiche non ancora arrivate al computer, tenute su questo dispositivo (IndexedDB): se la pagina
 * si chiude senza connessione, alla prossima apertura della lavagna ripartono da qui.
 */
import type { BinaryFileData, ExcalidrawElement } from './types'

export type Waiting = { elements: ExcalidrawElement[]; files: BinaryFileData[] }

const STORE = 'attesa'
let opening: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('rt-lavagna', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch((error: unknown) => { opening = null; throw error })
  return opening
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await open()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, mode)
    const request = action(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = transaction.onerror = () => reject(transaction.error)
  })
}

/** Una voce per pagina aperta: due schede della stessa lavagna non si cancellano a vicenda. */
const range = (lessonId: number) => IDBKeyRange.bound([lessonId], [lessonId, []])

export const outbox = {
  put: (lessonId: number, client: string, waiting: Waiting) => run('readwrite', (store) => store.put(waiting, [lessonId, client])),
  remove: (lessonId: number, client: string) => run('readwrite', (store) => store.delete([lessonId, client])),
  async load(lessonId: number): Promise<{ client: string; waiting: Waiting }[]> {
    const keys = await run('readonly', (store) => store.getAllKeys(range(lessonId))) as [number, string][]
    const values = await run('readonly', (store) => store.getAll(range(lessonId))) as Waiting[]
    return values.flatMap((waiting, i) => keys[i] ? [{ client: keys[i][1], waiting }] : [])
  },
}
