import { useEffect, useMemo, useState } from 'react'
import { encode } from 'uqr'

/** QR e conto alla rovescia; montato di nuovo (key) per ogni link. */
export function LinkQr({ url, expiresAt }: { url: string; expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  if (secondsLeft <= 0) return <p className="text-body text-muted-foreground">Il QR è scaduto: creane uno nuovo.</p>
  return (
    <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
      <QrCode value={url} />
      <div className="flex min-w-0 flex-col gap-1 text-body">
        <p>Inquadralo con la fotocamera del telefono o del tablet. Scade tra {formatSeconds(secondsLeft)}.</p>
        <code className="break-all text-meta text-muted-foreground" data-testid="device-login-url">{url}</code>
      </div>
    </div>
  )
}

function formatSeconds(total: number): string {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** QR in SVG, sempre nero su bianco (anche col tema scuro) perché le fotocamere lo leggano. */
function QrCode({ value }: { value: string }) {
  const { path, size } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 0 })
    const d = qr.data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join('')
    return { path: d, size: qr.size }
  }, [value])
  return (
    <svg
      role="img"
      aria-label="QR del link di accesso"
      viewBox={`-4 -4 ${size + 8} ${size + 8}`}
      className="size-48 shrink-0 rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <path d={path} fill="#000" />
    </svg>
  )
}
