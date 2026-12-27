import { Archive } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  archiveApi,
  compressPages,
  fileFacts,
  type Extraction,
  type FileFacts,
  type SourceOptions,
} from '@/api/archive'
import { errorMessage } from '@/api/client'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { Tooltip } from '@/components/ui/tooltip'
import { createPdfSession } from '@/lib/pdf'
import { defaultOptions, hasPages as pagedName, pageRange, sourceReasons, useSourceDefaults, type Uso } from '@/lib/sourceDefaults'
import { ExtractOptions, NotaControl, OptionGroup, PagesOptions, ReliabilityOptions, SourceFileIcon, UseOptions, type Affidabilita } from './SourceControls'
import { MaterialThumbnail, SourcePreview } from './SourcePreview'
import type { PendingMark } from './pageMarks'

export { UseOptions } from './SourceControls'

/** Le pagine salvate restano esatte (anche non contigue) finché l'utente non le cambia. */
function pagesText(value: string | number[] | null | undefined): string | null {
  if (value == null || value === '') return null
  return Array.isArray(value) ? compressPages(value) : value
}

function UsedBadge({ dates }: { dates: string[] }) {
  return (
    <Tooltip content={`Già usata: ${dates.join(', ')}`}>
      {(trigger) => (
        <span {...trigger} tabIndex={0} data-testid="page-used"
          className="rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground shadow-xs">
          usata
        </span>
      )}
    </Tooltip>
  )
}

export function AddSourceDialog({
  file,
  source,
  initial,
  hasSources,
  hasAudio = false,
  isGuide = false,
  onClose,
  onSubmit,
  submitLabel = 'Aggiungi',
}: {
  file?: File
  source?: { impronta: string; nome: string; pagine_totali?: number | null; tipo?: 'audio' | 'appunti' | 'materiale' }
  initial?: SourceOptions
  hasSources: boolean
  /** Con una registrazione la guida è l'audio. */
  hasAudio?: boolean
  /** La fonte è la guida della lezione: deve restarlo finché non se ne sceglie un'altra. */
  isGuide?: boolean
  onClose: () => void
  onSubmit: (options: SourceOptions) => Promise<void> | void
  submitLabel?: string
}) {
  const name = file?.name ?? source?.nome ?? ''
  const [facts, setFacts] = useState<FileFacts | null>(null)
  const [factsLoading, setFactsLoading] = useState(true)
  const [defaults] = useSourceDefaults()
  const [estrai, setEstrai] = useState<Extraction>(initial?.estrai ?? defaultOptions(name, defaults).estrai ?? 'immagini')
  const [uso, setUso] = useState<Uso>(
    initial?.uso ?? (hasSources || hasAudio ? defaultOptions(name, defaults).uso ?? 'contesto' : 'guida'),
  )
  const [affidabilita, setAffidabilita] = useState<Affidabilita>(initial?.affidabilita ?? 'normale')
  const [nota, setNota] = useState(initial?.nota ?? '')
  const reasons = sourceReasons({ name, options: { estrai }, hasAudio, isGuide })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const isNonMaterial = source?.tipo === 'audio' || source?.tipo === 'appunti'
  const hasPages = !isNonMaterial && /\.(pdf|pptx|docx|txt)$/i.test(name)
  const [pagine, setPagine] = useState<string | null>(pagesText(initial?.pagine))
  const [pending, setPending] = useState<PendingMark | null>(null)
  const [thumbFailed, setThumbFailed] = useState(false)
  const pdfSession = useMemo(() => createPdfSession(), [])
  useEffect(() => () => pdfSession.destroyAll(), [pdfSession])
  // Per una fonte già salvata il file non è sul computer: le pagine vengono dall'archivio.
  const previewFile = useMemo(() => file ?? (source ? new File([], source.nome, { lastModified: 0 }) : null), [file, source])
  useEffect(() => {
    let current = true
    async function load() {
      let result: FileFacts
      if (source) {
        const entry = (await archiveApi.lookup([source.impronta]))[source.impronta] ?? null
        result = { entry, pagine_totali: entry?.pagine_totali ?? source.pagine_totali ?? null, estrai: entry?.estrai ?? null }
      } else if (file) {
        result = await fileFacts(file)
      } else return
      if (!current) return
      setFacts(result)
      if (result.estrai && !initial?.estrai) setEstrai(defaultOptions(name, defaults, result.estrai).estrai ?? 'immagini')
      if (!initial?.pagine && result.entry?.da_continuare) {
        const [from, to] = result.entry.da_continuare.split('–')
        if (from && to) setPagine(`${from}-${to}`)
      }
    }
    void load()
      .catch(() => {
        /* Il riconoscimento non impedisce l'aggiunta di un file nuovo. */
      })
      .finally(() => {
        if (current) setFactsLoading(false)
      })
    return () => {
      current = false
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- i default contano solo all'apertura
  }, [file, source])
  const entry = facts?.entry ?? null
  const total = facts?.pagine_totali ?? null
  const usedBy = useMemo(() => {
    const map: Record<number, string[]> = {}
    for (const use of entry?.usate ?? []) for (const page of use.pagine ?? []) (map[page] ??= []).push(use.data)
    return map
  }, [entry])
  const badges = useMemo(
    () => Object.fromEntries(Object.entries(usedBy).map(([page, dates]) => [page, <UsedBadge key={page} dates={dates} />])),
    [usedBy],
  )
  const showPreview = !isNonMaterial && previewFile && (file ? true : pagedName(name) && !!entry)
  async function submit() {
    setBusy(true)
    setProblem(null)
    try {
      const range = pageRange(pagine)
      if (hasPages && range && (range[0] < 1 || range[1] < range[0] || (total && range[1] > total)))
        throw new Error('Pagine fuori intervallo')
      const trimmedNota = nota.trim()
      const hadInitialNota = Boolean(initial?.nota?.trim())
      const notaPatch = trimmedNota ? { nota: trimmedNota } : hadInitialNota ? { nota: '' } : {}
      await onSubmit(
        isNonMaterial
          ? { affidabilita, ...notaPatch }
          : { pagine: hasPages ? pagine : null, estrai, uso: estrai === 'solo_immagini' ? 'contesto' : uso, affidabilita, ...notaPatch },
      )
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open title={source ? 'Modifica fonte' : 'Aggiungi fonte'} onClose={onClose} className="w-[min(640px,calc(100vw-32px))]">
      <div className="mt-4 flex min-w-0 flex-col gap-4">
        <div className="min-w-0 overflow-hidden rounded-xl border border-dashed" data-testid="add-source-box">
          <div className="flex p-3">
            <div className="flex w-[84px] flex-col items-center gap-1 text-center">
              <div className="relative grid h-16 w-full place-items-center overflow-hidden rounded-lg border-2 border-primary bg-card">
                {file && pdfSession ? (
                  <MaterialThumbnail file={file} pdfSession={pdfSession} />
                ) : source && pagedName(name) && entry && !thumbFailed ? (
                  <img src={`/api/v1/archive/${source.impronta}/pages/1/thumb.webp`} alt="" className="h-full w-full object-cover"
                    onError={() => setThumbFailed(true)} />
                ) : (
                  <SourceFileIcon name={name} className="size-5 text-muted-foreground" />
                )}
                {entry && (
                  <Tooltip content="Già nell'archivio">
                    {(trigger) => (
                      <span {...trigger} tabIndex={0} aria-label="Già nell'archivio" data-testid="archive-badge"
                        className="absolute top-1 left-1 grid size-5 place-items-center rounded bg-background/80">
                        <Archive className="size-3" aria-hidden />
                      </span>
                    )}
                  </Tooltip>
                )}
              </div>
              <span className="w-full truncate text-meta text-muted-foreground" title={name}>{name}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3 border-t px-3 py-3">
            {!isNonMaterial && (
              <>
                <OptionGroup caption="Cosa usare">
                  <ExtractOptions value={estrai} onChange={setEstrai} unavailable={reasons.extract} />
                </OptionGroup>
                <OptionGroup caption="Come usarla">
                  <UseOptions value={uso} onChange={setUso} unavailable={reasons.use} off={reasons.off} />
                </OptionGroup>
              </>
            )}
            <OptionGroup caption="Affidabilità">
              <ReliabilityOptions value={affidabilita} onChange={setAffidabilita} />
            </OptionGroup>
            {hasPages && (total ?? 0) > 1 && (
              <OptionGroup caption="Pagine">
                <PagesOptions value={pagine} total={total} onChange={(value) => { setPagine(value); setPending(null) }} />
              </OptionGroup>
            )}
          </div>
          <div className="border-t px-3 py-3">
            <NotaControl value={nota} onChange={setNota} disabled={busy} />
          </div>
          {showPreview && previewFile && (
            <SourcePreview
              file={previewFile}
              selectedCount={1}
              facts={facts ?? undefined}
              factsLoading={factsLoading}
              pdfSession={pdfSession}
              pagine={pagine}
              pending={pending}
              onChangeRange={(value, mark) => { setPagine(value); setPending(mark) }}
              archiveOnly={!file}
              badges={badges}
            />
          )}
        </div>
        {problem && <Alert tone="danger">{problem}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Annulla
          </Button>
          <Button onClick={submit} disabled={busy}>
            {submitLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
