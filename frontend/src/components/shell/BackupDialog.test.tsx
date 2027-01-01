import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BackupDialog } from './BackupDialog'

describe('BackupDialog', () => {
  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute('open', '')
      }
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute('open')
      }
    }
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete window.__rtBackup
    delete window.pywebview
  })

  it('gli eventi simulati su window.__rtBackup muovono la barra', () => {
    render(<BackupDialog />)

    act(() => {
      window.__rtBackup?.({ inizio: true, tipo: 'backup' })
    })

    expect(screen.getByText('Backup in corso…')).toBeInTheDocument()
    expect(screen.getByText('0%')).toBeInTheDocument()

    act(() => {
      window.__rtBackup?.({ fase: 'database', fatto: 1, totale: 1 })
    })
    expect(screen.getByText('5%')).toBeInTheDocument()
    expect(screen.getByText('Database')).toBeInTheDocument()

    act(() => {
      window.__rtBackup?.({ fase: 'media', fatto: 50, totale: 100 })
    })
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('Media 50 di 100')).toBeInTheDocument()

    act(() => {
      window.__rtBackup?.({ fase: 'config', fatto: 1, totale: 1 })
    })
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect(screen.getByText('Configurazione')).toBeInTheDocument()
  })

  it('la fine mostra il riepilogo e i due pulsanti', () => {
    render(<BackupDialog />)

    act(() => {
      window.__rtBackup?.({
        fine: true,
        percorso: '/Users/test/backups/rt-backup-20261019-120000',
        riepilogo: ['Database salvato.', 'Media salvati.', 'Backup completo: /Users/test/backups/rt-backup-20261019-120000'],
        avviso_chiave: 'Chiave master non presente nel backup.',
      })
    })

    expect(screen.getByText('Backup completo')).toBeInTheDocument()
    expect(screen.getByText('Database salvato.')).toBeInTheDocument()
    expect(screen.getByText('Media salvati.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Chiudi' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salva una copia…' })).toBeInTheDocument()
  })

  it('«Salva una copia…» chiama l’API finta e passa a «Salvo una copia…»', async () => {
    const salvaMock = vi.fn().mockResolvedValue({ avviato: true })
    window.pywebview = { api: { salva_copia_backup: salvaMock } }

    render(<BackupDialog />)

    act(() => {
      window.__rtBackup?.({
        fine: true,
        percorso: '/Users/test/backups/rt-backup-20261019-120000',
        riepilogo: ['Backup completo.'],
      })
    })

    const copiaBtn = screen.getByRole('button', { name: 'Salva una copia…' })
    await userEvent.click(copiaBtn)

    expect(salvaMock).toHaveBeenCalledWith('/Users/test/backups/rt-backup-20261019-120000')
    expect(screen.getByText('Salvo una copia…')).toBeInTheDocument()
  })

  it('l’annullamento lascia il riepilogo', async () => {
    const salvaMock = vi.fn().mockResolvedValue({ annullato: true })
    window.pywebview = { api: { salva_copia_backup: salvaMock } }

    render(<BackupDialog />)

    act(() => {
      window.__rtBackup?.({
        fine: true,
        percorso: '/Users/test/backups/rt-backup-20261019-120000',
        riepilogo: ['Backup completo.'],
      })
    })

    const copiaBtn = screen.getByRole('button', { name: 'Salva una copia…' })
    await userEvent.click(copiaBtn)

    expect(salvaMock).toHaveBeenCalled()
    expect(screen.getByText('Backup completo')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salva una copia…' })).toBeInTheDocument()
  })

  it('un errore mostra l’avviso', () => {
    render(<BackupDialog />)

    act(() => {
      window.__rtBackup?.({ errore: 'Spazio su disco esaurito' })
    })

    expect(screen.getByText('Errore')).toBeInTheDocument()
    expect(screen.getByText('Spazio su disco esaurito')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Chiudi' })).toBeInTheDocument()
  })

  it('un’importazione fallita lascia riavviare RT, che è fermo', async () => {
    const restart = vi.fn()
    window.pywebview = { api: { salva_copia_backup: vi.fn(), riavvia_dopo_importazione: restart } }
    render(<BackupDialog />)
    act(() => {
      window.__rtBackup?.({ errore: 'Ripristino interrotto a metà: disco pieno.', tipo: 'importa' })
    })
    expect(screen.getByText('RT è fermo: riavvialo per tornare a lavorare.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Chiudi' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Riavvia RT' }))
    expect(restart).toHaveBeenCalledOnce()
  })
})

it.each(['esporta', 'importa'] as const)('mostra avanzamento e riepilogo di %s senza API', async tipo => {
  const restart = vi.fn(), reveal = vi.fn()
  window.pywebview = { api: { salva_copia_backup: vi.fn(), riavvia_dopo_importazione: restart, mostra_esportazione: reveal } }
  render(<BackupDialog />)
  act(() => window.__rtBackup?.({ inizio: true, tipo }))
  expect(screen.getByText(tipo === 'esporta' ? 'Esportazione in corso…' : 'Importazione in corso…')).toBeInTheDocument()
  act(() => window.__rtBackup?.({ fase: 'media', fatto: 1, totale: 2, tipo }))
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  act(() => window.__rtBackup?.({ fine: true, tipo, percorso: '/transfer', riepilogo: ['Dati salvati in /transfer'] }))
  expect(screen.getByText(tipo === 'esporta' ? 'Collezione esportata' : 'Collezione importata')).toBeInTheDocument()
  expect(screen.getByText('Dati salvati in /transfer')).toBeInTheDocument()
  if (tipo === 'importa') {
    await userEvent.click(screen.getByRole('button', { name: 'Riavvia RT' }))
    expect(restart).toHaveBeenCalledOnce()
  } else {
    await userEvent.click(screen.getByRole('button', { name: /Mostra/ }))
    expect(reveal).toHaveBeenCalledOnce()
  }
  delete window.pywebview
})

const finish = { fine: true as const, percorso: '/b/rt-backup-1', riepilogo: ['Fatto.'], avviso_chiave: 'Salva questa chiave.' }

it('mostra e copia la chiave, anche dopo «Salva una copia…»', async () => {
  const keyApi = vi.fn(async (copia?: boolean) => copia ? { ok: true } : { chiave: 'chiave-finta' })
  window.pywebview = { api: { salva_copia_backup: vi.fn(), chiave_backup: keyApi } }
  render(<BackupDialog />)
  act(() => window.__rtBackup?.(finish))
  expect(await screen.findByLabelText('Chiave del backup')).toHaveAttribute('type', 'password')
  await userEvent.click(screen.getByRole('button', { name: 'Mostra chiave' }))
  expect(screen.getByLabelText('Chiave del backup')).toHaveAttribute('type', 'text')
  await userEvent.click(screen.getByRole('button', { name: 'Copia chiave' }))
  expect(keyApi).toHaveBeenLastCalledWith(true)
  expect(await screen.findByRole('button', { name: 'Copiata' })).toBeInTheDocument()
  act(() => window.__rtBackup?.({ fine: true, tipo: 'copia', percorso: '/usb/b.rtdb' }))
  expect(await screen.findByLabelText('Chiave del backup')).toHaveValue('chiave-finta')
  delete window.pywebview
})

it('dopo l’importazione su un altro computer chiede la chiave', async () => {
  const use = vi.fn().mockResolvedValueOnce({ errore: 'Questa chiave non apre il backup.' }).mockResolvedValue({ ok: true })
  window.pywebview = { api: { salva_copia_backup: vi.fn(), usa_chiave_backup: use } }
  render(<BackupDialog />)
  act(() => window.__rtBackup?.({ fine: true, tipo: 'importa', percorso: '/x', riepilogo: [], chiave_mancante: true }))
  await userEvent.type(screen.getByLabelText('Chiave del backup'), 'abc')
  await userEvent.click(screen.getByRole('button', { name: 'Usa chiave' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('non apre il backup')
  await userEvent.click(screen.getByRole('button', { name: 'Usa chiave' }))
  expect(await screen.findByText('Chiavi API ritrovate.')).toBeInTheDocument()
  expect(use).toHaveBeenCalledWith('abc')
  delete window.pywebview
})
