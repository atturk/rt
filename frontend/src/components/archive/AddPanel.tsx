import { useId, useState } from 'react'
import { compressPages, type SourceOptions } from '@/api/archive'
import { errorMessage } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { UseOptions } from '@/components/sources/AddSourceDialog'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

export function AddPanel({
  tipo,
  pagineTotali,
  daContinuare,
  materie,
  selected,
  origin,
  defaultLessonId,
  mode,
  pending,
  onClose,
  onAdd,
}: {
  tipo?: string
  pagineTotali?: number | null
  daContinuare?: string | null
  materie: string[]
  selected: number[]
  origin: number | null
  defaultLessonId?: number | null
  mode: 'source' | 'media'
  pending: boolean
  onClose: () => void
  onAdd: (lessonId: number, pages: number[] | null, uso: NonNullable<SourceOptions['uso']>) => Promise<void>
}) {
  const lessons = useLessons()
  const lessonSelectId = useId()
  const eligible = [...(lessons.data ?? [])]
    .filter((l) => l.id === origin || materie.length === 0 || materie.includes(l.materia))
    .sort((a, b) => b.data.localeCompare(a.data))
  const [lessonId, setLessonId] = useState(origin ?? defaultLessonId ?? 0)
  const target = lessonId || eligible[0]?.id || 0
  const range = daContinuare?.split('–')
  const [from, setFrom] = useState(range?.[0] ?? '1')
  const [to, setTo] = useState(range?.[1] ?? String(pagineTotali ?? ''))
  const [uso, setUso] = useState<NonNullable<SourceOptions['uso']>>('contesto')
  const [problem, setProblem] = useState<string | null>(null)

  async function submit() {
    try {
      const start = Number(from)
      const end = Number(to)
      if (
        mode === 'source' &&
        selected.length === 0 &&
        tipo !== 'audio' &&
        pagineTotali !== null &&
        pagineTotali !== undefined &&
        (!Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 1 ||
          end < start ||
          end > pagineTotali)
      ) {
        throw new Error('Pagine fuori intervallo')
      }
      const pages = selected.length
        ? selected
        : tipo === 'audio' || pagineTotali === null || pagineTotali === undefined
          ? null
          : Array.from({ length: end - start + 1 }, (_, i) => start + i)
      await onAdd(target, pages, uso)
    } catch (error) {
      setProblem(errorMessage(error))
    }
  }

  const showPages =
    mode === 'source' && tipo !== 'audio' && pagineTotali !== null && pagineTotali !== undefined

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3" aria-label="Aggiungi">
      <div className="flex flex-col gap-1">
        <label htmlFor={lessonSelectId} className="text-meta font-medium text-muted-foreground">
          Lezione
        </label>
        <select
          id={lessonSelectId}
          aria-label="Lezione"
          value={target}
          onChange={(e) => setLessonId(Number(e.target.value))}
          className="rounded-md border bg-card p-2 text-body"
        >
          {eligible.map((l) => (
            <option key={l.id} value={l.id}>
              {l.data} · {l.titolo || l.argomenti || l.materia}
            </option>
          ))}
        </select>
      </div>

      {showPages && (
        <div className="flex flex-col gap-1">
          <span className="text-meta font-medium text-muted-foreground">Pagine</span>
          {selected.length > 0 ? (
            <span className="text-meta">{compressPages(selected)}</span>
          ) : (
            <div className="flex gap-3">
              <label className="flex items-center gap-1.5 text-meta">
                Da
                <input
                  aria-label="Da"
                  type="number"
                  min="1"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className="w-20 rounded-md border bg-card p-1 text-body"
                />
              </label>
              <label className="flex items-center gap-1.5 text-meta">
                A
                <input
                  aria-label="A"
                  type="number"
                  min={from}
                  max={pagineTotali ?? undefined}
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className="w-20 rounded-md border bg-card p-1 text-body"
                />
              </label>
            </div>
          )}
        </div>
      )}

      {mode === 'source' && (
        <div className="flex flex-col gap-1">
          <span className="text-meta font-medium text-muted-foreground">Uso</span>
          <UseOptions value={uso} onChange={setUso} />
        </div>
      )}

      {problem && <Alert tone="danger">{problem}</Alert>}

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Annulla
        </Button>
        <Button onClick={submit} disabled={pending || !target}>
          Aggiungi
        </Button>
      </div>
    </div>
  )
}
