import { useEffect, useState } from 'react'

import { Check, Copy } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { SecretInput } from '@/components/ui/secret-input'

/** La chiave che apre le chiavi API del backup, da salvare altrove. Coperta finché non si preme l'occhio. */
export function BackupKey({ notice }: { notice: string }) {
  const [key, setKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.pywebview?.api.chiave_backup?.()
      .then((res) => {
        if (!alive) return
        if (res.chiave) setKey(res.chiave)
        else setError(res.errore ?? null)
      })
      .catch(() => alive && setError('Chiave non disponibile.'))
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  // La copia passa dall'app: dopo una risposta asincrona la pagina non può scrivere negli appunti.
  const copy = async () => {
    setError(null)
    const res = await window.pywebview?.api.chiave_backup?.(true).catch(() => null)
    if (res?.ok) setCopied(true)
    else setError(res?.errore ?? 'Non riesco a copiare la chiave.')
  }

  if (!key) return error ? <Alert tone="warning" className="text-xs">{error}</Alert> : null
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <p className="text-xs">{notice}</p>
      <div className="flex items-center gap-1.5">
        <SecretInput readOnly value={key} aria-label="Chiave del backup" className="font-mono text-[11px]" />
        <IconButton icon={copied ? Check : Copy} label={copied ? 'Copiata' : 'Copia chiave'} onClick={() => void copy()} />
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}

/** Dopo un'importazione su un altro computer: la chiave salvata col backup riapre le chiavi API. */
export function RestoreKey() {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!window.pywebview?.api.usa_chiave_backup) return null
  if (done) return <Alert className="text-xs">Chiavi API ritrovate.</Alert>

  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await window.pywebview?.api.usa_chiave_backup?.(value).catch(() => null)
    setBusy(false)
    if (res?.ok) setDone(true)
    else setError(res?.errore ?? 'Non riesco a salvare la chiave.')
  }

  return (
    <form
      className="flex flex-col gap-2 rounded-md border p-3"
      onSubmit={(e) => { e.preventDefault(); void submit() }}
    >
      <p className="text-xs">Incolla la chiave del backup per ritrovare le chiavi API. Se non l’hai, riavvia e reinseriscile nelle Impostazioni.</p>
      <div className="flex items-center gap-2">
        <SecretInput value={value} onChange={(e) => setValue(e.target.value)} aria-label="Chiave del backup" className="font-mono text-[11px]" />
        <Button type="submit" disabled={busy || !value.trim()}>{busy ? 'Controllo…' : 'Usa chiave'}</Button>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </form>
  )
}
