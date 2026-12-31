import { useId, useState } from 'react'
import { compressPages, type SourceOptions } from '@/api/archive'
import { errorMessage } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { UseOptions } from '@/components/sources/AddSourceDialog'
import { parseRanges, rangesProblem } from '@/components/sources/pageMarks'
import { RangesInput } from '@/components/sources/SourceControls'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'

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
  const [pagine, setPagine] = useState<string | null>(
    daContinuare ?? (pagineTotali ? `1-${pagineTotali}` : null),
  )
  const [uso, setUso] = useState<NonNullable<SourceOptions['uso']>>('contesto')
  const [problem, setProblem] = useState<string | null>(null)

  async function submit() {
    try {
      const ranges = parseRanges(pagine)
      const paged = tipo !== 'audio' && pagineTotali !== null && pagineTotali !== undefined
      if (mode === 'source' && selected.length === 0 && paged && rangesProblem(ranges, pagineTotali)) {
        throw new Error('Pagine fuori intervallo')
      }
      // Senza intervalli (tolti tutti i chip) valgono tutte le pagine.
      const chosen = ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))
      const pages = selected.length
        ? selected
        : !paged
          ? null
          : chosen.length
            ? chosen
            : Array.from({ length: pagineTotali }, (_, i) => i + 1)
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
        <Select
          id={lessonSelectId}
          aria-label="Lezione"
          value={target}
          onChange={(e) => setLessonId(Number(e.target.value))}
          className="h-(--control-size) text-body"
        >
          {eligible.map((l) => (
            <option key={l.id} value={l.id}>
              {l.data} · {l.titolo || l.argomenti || l.materia}
            </option>
          ))}
        </Select>
      </div>

      {showPages && (
        <div className="flex flex-col gap-1">
          <span className="text-meta font-medium text-muted-foreground">Pagine</span>
          {selected.length > 0 ? (
            <span className="text-meta">{compressPages(selected)}</span>
          ) : (
            <RangesInput value={pagine} total={pagineTotali ?? null} onChange={setPagine} />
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
