import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { LessonImage } from '@/api/images'
import { ImageCaptionDialog } from './ImageCaptionDialog'

const image = { name: 'a.png', url: '/a.png', caption: '', caption_auto: 'Aorta' } as LessonImage
afterEach(cleanup)

it('parte dalla didascalia che si legge e Invio salva senza andare a capo', async () => {
  const save = vi.fn().mockResolvedValue(undefined)
  const close = vi.fn()
  render(<ImageCaptionDialog image={image} onClose={close} onSave={save} />)
  const field = screen.getByRole('textbox', { name: 'Didascalia' })
  expect(field).toHaveValue('Aorta')
  fireEvent.change(field, { target: { value: ' Arco aortico ' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(save).toHaveBeenCalledWith('Arco aortico')
  await waitFor(() => expect(close).toHaveBeenCalled())
})

it('se il salvataggio non riesce resta aperta con il testo scritto', async () => {
  const close = vi.fn()
  render(<ImageCaptionDialog image={{ ...image, caption: 'Mia' }} onClose={close} onSave={vi.fn().mockRejectedValue(new Error('Lezione occupata'))} />)
  const field = screen.getByRole('textbox', { name: 'Didascalia' })
  expect(field).toHaveValue('Mia')
  fireEvent.change(field, { target: { value: '' } })
  expect(field).toHaveAttribute('placeholder', 'Aorta')
  fireEvent.click(screen.getByRole('button', { name: 'Salva' }))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(close).not.toHaveBeenCalled()
})
