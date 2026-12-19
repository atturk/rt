import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'

import { errorMessage } from '@/api/client'
import { useLogin } from '@/api/hooks'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const AUTO_LOGIN_KEY = 'rt-auto-login-ts'
const AUTO_LOGIN_COOLDOWN_MS = 10_000

function canAttemptAutoLogin(): boolean {
  try {
    const raw = sessionStorage.getItem(AUTO_LOGIN_KEY)
    if (!raw) return true
    const last = Number(raw)
    return !Number.isFinite(last) || Date.now() - last > AUTO_LOGIN_COOLDOWN_MS
  } catch {
    return true
  }
}

/** Pagina di accesso: nell'app desktop tenta il rientro automatico tramite il bridge nativo. */
export function LoginPage() {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const login = useLogin()
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [autoLoggingIn, setAutoLoggingIn] = useState(() => {
    if (typeof window === 'undefined') return false
    return typeof window.pywebview?.api?.nuovo_accesso === 'function' && canAttemptAutoLogin()
  })
  const attemptedRef = useRef(false)
  const from = (location.state as { from?: string } | null)?.from ?? '/'

  useEffect(() => {
    let cancelled = false

    const tryAutoLogin = () => {
      if (attemptedRef.current || cancelled) return
      const fn = window.pywebview?.api?.nuovo_accesso
      if (typeof fn !== 'function') return
      if (!canAttemptAutoLogin()) {
        setAutoLoggingIn(false)
        return
      }
      attemptedRef.current = true
      try {
        sessionStorage.setItem(AUTO_LOGIN_KEY, String(Date.now()))
      } catch {
        // sessionStorage non disponibile: si procede comunque con il tentativo singolo in memoria
      }
      setAutoLoggingIn(true)
      Promise.resolve(fn())
        .then((res) => {
          if (cancelled) return
          if (res?.login_code) {
            window.location.replace(`/login?code=${encodeURIComponent(res.login_code)}&app=1`)
          } else {
            setAutoLoggingIn(false)
          }
        })
        .catch(() => {
          if (!cancelled) setAutoLoggingIn(false)
        })
    }

    tryAutoLogin()
    window.addEventListener('pywebviewready', tryAutoLogin)
    return () => {
      cancelled = true
      window.removeEventListener('pywebviewready', tryAutoLogin)
    }
  }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    login.mutate(token.trim(), { onSuccess: () => navigate(from, { replace: true }) })
  }

  if (autoLoggingIn) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-4">
        <Card className="w-full max-w-md p-6">
          <h1 className="text-3xl font-bold tracking-tighter">
            rt<span className="text-success">.</span>
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">Accesso…</p>
        </Card>
      </main>
    )
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-md p-6">
        <h1 className="text-3xl font-bold tracking-tighter">
          rt<span className="text-success">.</span>
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Per entrare da questo dispositivo crea un nuovo QR sul computer: Impostazioni &gt; Accesso da altri dispositivi.
        </p>
        {params.get('error') === 'link' && (
          <Alert tone="warning" className="mt-4">
            Il QR è scaduto o è già stato usato. Creane uno nuovo sul computer.
          </Alert>
        )}
        <div className="mt-5">
          {!showToken ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowToken(true)}>
              Ho un token
            </Button>
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-2">
              <Label htmlFor="token">Token</Label>
              <Input
                id="token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
              {login.isError && <Alert tone="danger">{errorMessage(login.error)}</Alert>}
              <Button type="submit" className="mt-2" disabled={!token.trim() || login.isPending}>
                Accedi
              </Button>
            </form>
          )}
        </div>
      </Card>
    </main>
  )
}
