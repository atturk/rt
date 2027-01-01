import { afterEach, expect, it, vi } from 'vitest'

import { openBoardWindow } from './boardWindow'

afterEach(() => { delete window.pywebview; vi.restoreAllMocks() })

it('nell’app apre una finestra di RT, nel browser una scheda', () => {
  const tab = vi.spyOn(window, 'open').mockReturnValue(null)
  openBoardWindow(7)
  expect(tab).toHaveBeenCalledWith('/lavagna/7', 'rt-lavagna-7')
  const apri = vi.fn().mockResolvedValue({ ok: true })
  window.pywebview = { api: { salva_copia_backup: vi.fn(), apri_lavagna: apri } }
  openBoardWindow(7)
  expect(apri).toHaveBeenCalledWith(7)
  expect(tab).toHaveBeenCalledOnce()
})
