import { Info } from 'lucide-react'
import { useState } from 'react'

import { errorMessage } from '@/api/client'
import type { LessonImage } from '@/api/images'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'

type Props = { image: LessonImage | null; onClose: () => void; onSave: (caption: string) => Promise<void> }

/** Didascalia (testo alternativo) di un'immagine. Vuota torna a quella automatica, che si legge nel campo. */
export function ImageCaptionDialog({ image, onClose, onSave }: Props) {
  const [saving, setSaving] = useState(false)
  return (
    <Modal
      open={image !== null}
      onClose={onClose}
      title={
        <span className="flex items-center gap-1.5">
          Didascalia
          <Tooltip content="È anche il testo alternativo. Si legge sotto l'immagine nel PDF e nel visore. Se la lasci vuota torna quella automatica.">
            {(trigger) => (
              <button
                type="button"
                {...trigger}
                aria-label="Informazioni sulla didascalia"
                className="inline-flex size-4 shrink-0 cursor-default items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Info className="size-3.5" aria-hidden />
              </button>
            )}
          </Tooltip>
        </span>
      }
      compact
      closeDisabled={saving}
      testId="image-caption-dialog"
    >
      {image && <CaptionForm key={image.name} image={image} saving={saving} setSaving={setSaving} onClose={onClose} onSave={onSave} />}
    </Modal>
  )
}

function CaptionForm({ image, saving, setSaving, onClose, onSave }: Props & {
  image: LessonImage
  saving: boolean
  setSaving: (saving: boolean) => void
}) {
  const [initial] = useState(image.caption || image.caption_auto || '')
  const [text, setText] = useState(initial)
  const [error, setError] = useState<unknown>(null)
  const save = async () => {
    if (saving) return
    // Senza modifiche la didascalia automatica resta tale: non diventa una scritta a mano.
    if (text.trim() === initial.trim()) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSave(text.trim())
      onClose()
    } catch (e) {
      setError(e)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {image.url && <img src={image.url} alt="" className="max-h-44 w-full rounded-md border bg-muted/40 object-contain" />}
      <Textarea
        autoFocus
        aria-label="Didascalia"
        rows={3}
        maxLength={300}
        value={text}
        placeholder={image.caption_auto || 'Nessuna didascalia'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Una riga sola nel documento: Invio salva.
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          void save()
        }}
      />
      {error !== null && <p role="alert" className="text-meta text-danger">{errorMessage(error)}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" disabled={saving} onClick={onClose}>Annulla</Button>
        <Button size="sm" type="submit" disabled={saving}>Salva</Button>
      </div>
    </form>
  )
}
