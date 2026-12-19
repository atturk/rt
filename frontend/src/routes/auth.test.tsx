import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LoginPage } from './auth'

function renderLogin(path = '/login') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<p>Home</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  sessionStorage.clear()
  delete window.pywebview
})

afterEach(() => {
  sessionStorage.clear()
  delete window.pywebview
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('LoginPage', () => {
  it('fuori dall’app nasconde il campo token finché non si preme «Ho un token»', async () => {
    const user = userEvent.setup()
    renderLogin()

    expect(screen.getByText('Per entrare da questo dispositivo crea un nuovo QR sul computer: Impostazioni > Accesso da altri dispositivi.')).toBeVisible()
    expect(screen.queryByLabelText('Token')).toBeNull()
    expect(screen.queryByLabelText('Token API')).toBeNull()
    expect(screen.queryByText(/Token perso/)).toBeNull()
    expect(screen.queryByText(/Apri RT dal Mac/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Ho un token' }))
    expect(screen.getByLabelText('Token')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Accedi' })).toBeDisabled()
  })

  it('mostra il messaggio del QR scaduto con ?error=link', () => {
    renderLogin('/login?error=link')
    expect(screen.getByText('Il QR è scaduto o è già stato usato. Creane uno nuovo sul computer.')).toBeVisible()
  })

  it('nell’app desktop chiama nuovo_accesso e reindirizza con ?code=...&app=1', async () => {
    const replaceMock = vi.fn()
    vi.stubGlobal('location', { ...window.location, replace: replaceMock })
    let resolveCode!: (val: { login_code: string }) => void
    const nuovoAccesso = vi.fn(
      () => new Promise<{ login_code: string }>((resolve) => { resolveCode = resolve }),
    )
    window.pywebview = { api: { salva_copia_backup: vi.fn(), nuovo_accesso: nuovoAccesso } }

    renderLogin()

    expect(screen.getByText('Accesso…')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Ho un token' })).toBeNull()
    expect(nuovoAccesso).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveCode({ login_code: 'abc-123' })
    })
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/login?code=abc-123&app=1'))
  })

  it('attende pywebviewready e ripiega sulla pagina normale se nuovo_accesso fallisce', async () => {
    const nuovoAccesso = vi.fn().mockResolvedValue({ errore: 'boom' })
    renderLogin()
    expect(screen.getByRole('button', { name: 'Ho un token' })).toBeVisible()

    window.pywebview = { api: { salva_copia_backup: vi.fn(), nuovo_accesso: nuovoAccesso } }
    await act(async () => {
      window.dispatchEvent(new Event('pywebviewready'))
    })
    await waitFor(() => expect(nuovoAccesso).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: 'Ho un token' })).toBeVisible()
  })

  it('non ripete il tentativo automatico prima di 10 secondi', () => {
    sessionStorage.setItem('rt-auto-login-ts', String(Date.now()))
    const nuovoAccesso = vi.fn().mockResolvedValue({ login_code: 'non-usato' })
    window.pywebview = { api: { salva_copia_backup: vi.fn(), nuovo_accesso: nuovoAccesso } }

    renderLogin()

    expect(nuovoAccesso).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Ho un token' })).toBeVisible()
  })
})
