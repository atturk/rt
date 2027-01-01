import { useEffect, useRef } from 'react'
import { useParams } from 'react-router'

import { useLesson, useLessonDocument } from '@/api/hooks'
import { lessonTitle } from '@/lib/format'
import { withImageUrls } from '@/lib/images'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { renderDelimitedMath } from '@/lib/math'
import { PDF_DEFAULTS, pdfOptions, printCss, type PdfImages } from '@/lib/pdfOptions'
import { layoutPrintDocument, waitForImagesLoaded, type PrintLayout } from '@/lib/printDocument'

import { RtSiteQr } from './RtSiteQr'

const DEFAULT_CSS = printCss(PDF_DEFAULTS)

/** Chiamata da rt/api/routers/lessons.py (apply_print_layout) prima di creare il PDF. */
type RtPrint = { apply: (config: { options: unknown; images: PdfImages; mark?: boolean }) => Promise<PrintLayout> }

export function PrintLessonPage() {
  const { lessonId } = useParams()
  const id = Number(lessonId)
  const lessonQuery = useLesson(id)
  const docQuery = useLessonDocument(id)
  const rootRef = useRef<HTMLDivElement>(null)
  const styleRef = useRef<HTMLStyleElement>(null)

  const lesson = lessonQuery.data
  const doc = docQuery.data

  useEffect(() => {
    delete document.body.dataset.ready
    const root = rootRef.current
    if (!root || !doc) return

    // Prepara l'HTML con le immagini ridotte a max=1600
    const rawHtml = withImageUrls(doc.html, id, 1600)
    root.innerHTML = rawHtml
    // Il timecode va solo accanto al titolo: qui non c'è .rt-document che nasconde il paragrafo.
    root.querySelectorAll('[data-unit-timecode]').forEach((el) => el.remove())

    // Aggiungi i timecode accanto al titolo della sottounità (in grigio 8,5 pt)
    for (const section of doc.sections || []) {
      if (!section.start_formatted) continue
      const heading = root.querySelector<HTMLElement>(`[data-unit-id="${CSS.escape(section.unit_id)}"]`)
      if (!heading) continue
      const tc = document.createElement('span')
      tc.className = 'print-timecode'
      tc.textContent = ` ${section.start_formatted}`
      heading.appendChild(tc)
    }

    let current = true
    void (async () => {
      // Formule temml
      await renderDelimitedMath(root)
      // Da qui in poi si impagina sempre da questa copia: l'anteprima lo rifà a ogni scelta.
      const base = root.cloneNode(true) as HTMLElement
      const apply: RtPrint['apply'] = async ({ options, images, mark }) => {
        const chosen = pdfOptions(options)
        if (styleRef.current) styleRef.current.textContent = printCss(chosen)
        const layout = layoutPrintDocument(base, root, chosen, images, mark)
        await Promise.all([waitForImagesLoaded(root), document.fonts?.ready])
        return layout
      }
      await apply({ options: PDF_DEFAULTS, images: {} })
      if (!current) return
      ;(window as unknown as { rtPrint?: RtPrint }).rtPrint = { apply }
      // Segnala a Playwright che la pagina è pronta per page.pdf
      document.body.dataset.ready = '1'
    })()

    return () => {
      current = false
      delete document.body.dataset.ready
    }
  }, [doc, lesson, id])

  if (!lesson || !doc) {
    return null
  }

  const metaParts = [
    lesson.materia ? subjectName(lesson.materia) : null,
    lesson.docente?.trim() || null,
    lesson.data ? shortDate(lesson.data) : null,
  ].filter(Boolean)

  return (
    <article className="print-page">
      <style ref={styleRef}>{DEFAULT_CSS}</style>

      {metaParts.length > 0 && (
        <div className="print-header">
          {metaParts.join(' · ')}
        </div>
      )}

      <h1 className="print-title">
        {lessonTitle(lesson)}
      </h1>

      <div ref={rootRef} className="print-content" />

      <div className="print-rt-stamp" data-rt-stamp>
        <RtSiteQr />
      </div>
    </article>
  )
}
