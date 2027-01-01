import { useEffect, useRef, useState } from 'react'

import { errorMessage } from '@/api/client'
import { useLan, useLoginLink, useSetLan, useTailnet } from '@/api/hooks'
import { LinkQr } from '@/components/settings/LinkQr'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { deviceLoginUrl, isLoopback } from '@/lib/deviceLogin'

/** QR che apre questa lavagna su un altro dispositivo. Se RT non è ancora raggiungibile propone di accendere la rete locale. */
export function BoardQrDialog({ lessonId, onClose }: { lessonId: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [restartedAt, setRestartedAt] = useState<number | null>(null)
  const lan = useLan(restartedAt !== null)
  const tailnet = useTailnet().data
  const setLan = useSetLan()
  const login = useLoginLink()
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null)
  const here = window.location.origin
  const local = isLoopback(here)
  const info = lan.data
  const lanReady = Boolean(info?.enabled && info.active && lan.dataUpdatedAt > (restartedAt ?? 0))
  const origin = !local ? here : lanReady ? info?.addresses?.[0] ?? null : tailnet?.serve ? tailnet.origin ?? null : null
  const waiting = restartedAt !== null && !lanReady

  useEffect(() => {
    const element = dialog.current
    element?.showModal?.()
    return () => element?.close?.()
  }, [])

  const create = (target: string) => login.mutate(undefined, {
    onSuccess: (data) => {
      const url = deviceLoginUrl(data.url, target, `/lavagna/${lessonId}`)
      if (url) setLink({ url, expiresAt: Date.now() + data.expires_in * 1000 })
    },
  })
  // Il QR arriva da solo appena c'è un indirizzo raggiungibile.
  const asked = useRef<string | null>(null)
  useEffect(() => {
    if (!origin || asked.current === origin) return
    asked.current = origin
    create(origin)
  }, [origin]) // oxlint-disable-line react-hooks/exhaustive-deps

  return (
    <dialog ref={dialog} aria-labelledby="board-qr-title" data-testid="board-qr-dialog" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
      className="m-auto w-[min(520px,calc(100vw-24px))] rounded-xl border bg-card p-0 text-foreground shadow-panel backdrop:bg-black/40">
      <div className="flex flex-col gap-4 p-5">
        <h2 id="board-qr-title" className="text-[17px] font-semibold">Apri la lavagna su un altro dispositivo</h2>
        {setLan.isError && <Alert tone="danger">{errorMessage(setLan.error)}</Alert>}
        {login.isError && <Alert tone="danger">{errorMessage(login.error)}</Alert>}
        {waiting ? <Alert>RT si prepara per la rete locale: qualche secondo…</Alert>
          : link ? <LinkQr key={link.url} {...link} />
          : !origin && info ? (info.enabled && info.active ? <Alert tone="warning">Non trovo l'indirizzo di questo computer nella rete: controlla la Wi‑Fi.</Alert>
            : <p className="text-body">L'altro dispositivo deve essere sulla stessa rete Wi‑Fi del computer. Accendi l'accesso solo su reti di cui ti fidi: la connessione non è cifrata.</p>)
          : !login.isError && <p role="status" className="text-body text-muted-foreground">Creo il QR…</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Chiudi</Button>
          {!origin && info && !waiting && !info.active && (
            <Button disabled={setLan.isPending} onClick={() => setLan.mutate(true, { onSuccess: () => setRestartedAt(Date.now()) })}>Accendi e crea il QR</Button>
          )}
          {origin && link && <Button variant="outline" disabled={login.isPending} onClick={() => create(origin)}>Nuovo QR</Button>}
        </div>
      </div>
    </dialog>
  )
}
