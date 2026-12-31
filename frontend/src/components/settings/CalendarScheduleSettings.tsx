import { useContext, useEffect, useRef, useState } from 'react'
import { UNSAFE_LocationContext } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Download, Upload } from 'lucide-react'
import { calendarKeys, calendarTransferApi } from '@/api/calendar'
import { subjectsKeys } from '@/api/subjects'
import { errorMessage } from '@/api/client'
import { saveFile } from '@/lib/fileExport'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { DatePicker } from '@/components/ui/date-time-picker'
import { Modal } from '@/components/ui/modal'
import { SettingsRow } from './ui'

export function CalendarScheduleSettings({ onError }: { onError: (error: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const locationContext = useContext(UNSAFE_LocationContext)
  const location = locationContext?.location
  const initialFile = (location?.state as { importCalendarFile?: { name: string; data: Record<string, unknown> } } | null)?.importCalendarFile ?? null
  const [file, setFile] = useState<{ name: string; data: Record<string, unknown> } | null>(initialFile)
  const [period, setPeriod] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const client = useQueryClient()

  useEffect(() => {
    if (initialFile) {
      window.history.replaceState({}, '')
    }
  }, [initialFile])
  const valid = !period || !!from && !!to && from <= to
  const preview = useQuery({ queryKey: ['calendar-import-preview', file?.data, period, from, to],
    queryFn: () => calendarTransferApi.import(file!.data, true, period ? from : undefined, period ? to : undefined),
    enabled: !!file && valid, retry: false, staleTime: 0,
  })
  const mutation = useMutation({ mutationFn: () => calendarTransferApi.import(file!.data, false, period ? from : undefined, period ? to : undefined),
    onSuccess: () => {
      setFile(null)
      void client.invalidateQueries({ queryKey: calendarKeys.all })
      void client.invalidateQueries({ queryKey: subjectsKeys.all })
    },
  })
  async function exportFile() {
    setExporting(true); onError(null)
    try {
      const data = await calendarTransferApi.export()
      const now = new Date()
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const file = new File([JSON.stringify(data, null, 2)], `rt-orario-${date}.rtcal`, { type: 'application/json' })
      saveFile(file)
    } catch (error) { onError(errorMessage(error)) }
    finally { setExporting(false) }
  }
  const conflicts = preview.data?.conflicts ?? 0
  return <>
    <SettingsRow
      label="Orario del calendario"
      description="Esporta o importa la programmazione settimanale (.rtcal)."
      compactControl
      control={
        <div className="flex items-center gap-1">
          <IconButton icon={Download} label="Esporta l’orario" disabled={exporting} onClick={() => void exportFile()} />
          <IconButton icon={Upload} label="Importa un orario" onClick={() => input.current?.click()} />
          <input ref={input} type="file" accept=".rtcal,.json" aria-label="File dell’orario" className="hidden" onChange={event => {
            const chosen = event.target.files?.[0]
            event.target.value = ''
            if (!chosen) return
            onError(null); mutation.reset()
            if (chosen.size > 1024 * 1024) { onError('Il file supera 1 MB.'); return }
            void chosen.text().then(text => {
              const data: unknown = JSON.parse(text)
              if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('File non valido')
              setPeriod(false); setFrom(''); setTo('')
              setFile({ name: chosen.name, data: data as Record<string, unknown> })
            }).catch(() => onError('Il file non contiene un orario valido.'))
          }} />
        </div>
      }
    />
    <Modal title="Importa orario" open={!!file} onClose={() => { if (!mutation.isPending) setFile(null) }}>
      <div className="mt-4 flex flex-col gap-3">
        <p className="text-sm">{file?.name}{preview.data ? ` · ${preview.data.subjects} materie` : ''}</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={period} onChange={event => setPeriod(event.target.checked)} disabled={mutation.isPending} />Solo in un periodo</label>
        {period && <div className="grid grid-cols-2 gap-2">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="calendar-import-from" className="text-sm">Dal</label>
            <DatePicker id="calendar-import-from" label="Dal" value={from} onChange={setFrom} disabled={mutation.isPending} />
          </div>
          <div className="grid min-w-0 gap-1">
            <label htmlFor="calendar-import-to" className="text-sm">Al</label>
            <DatePicker id="calendar-import-to" label="Al" value={to} min={from} onChange={setTo} disabled={mutation.isPending} />
          </div>
        </div>}
        {preview.isError && <Alert tone="danger">{errorMessage(preview.error)}</Alert>}
        {mutation.isError && <Alert tone="danger">{errorMessage(mutation.error)}</Alert>}
        {conflicts > 0 && <div className="flex items-center gap-2 text-sm text-danger"><AlertTriangle aria-hidden className="size-5 shrink-0" /><span>Sostituisce l’orario attuale{period && from && to ? ` dal ${from} al ${to}` : ''}</span></div>}
        <div className="flex justify-end gap-2"><Button disabled={mutation.isPending} onClick={() => setFile(null)}>Annulla</Button>
          <Button disabled={!valid || !preview.data || preview.isFetching || preview.isError || mutation.isPending} className={conflicts > 0 ? 'bg-danger text-white hover:bg-danger/90' : undefined} onClick={() => mutation.mutate()}>{conflicts > 0 ? 'Sostituisci' : 'Importa'}</Button>
        </div>
      </div>
    </Modal>
  </>
}
