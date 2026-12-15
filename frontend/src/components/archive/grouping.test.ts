import { describe, expect, it } from 'vitest'
import type { ArchiveRow } from '@/api/archive'
import { displayName, fileTypeLabel, formatLongDayMonth, formatShortDate, groupFiles, plural } from './grouping'

const NOW = new Date(2026, 11, 2, 12, 0, 0) // 2 dic 2026

function row(overrides: Partial<ArchiveRow>): ArchiveRow {
  return {
    impronta: 'a'.repeat(64),
    nome: 'file.pdf',
    tipo: 'slide',
    pagine_totali: 10,
    durata_s: null,
    dimensione: 1024,
    aggiunto_il: '2026-11-30T10:00:00Z',
    materie: [],
    usi: 0,
    lezioni: [],
    da_continuare: null,
    versione: 1,
    ...overrides,
  }
}

describe('plural', () => {
  it('handles singular and plural forms', () => {
    expect(plural(0, 'pagina', 'pagine')).toBe('0 pagine')
    expect(plural(1, 'pagina', 'pagine')).toBe('1 pagina')
    expect(plural(2, 'pagina', 'pagine')).toBe('2 pagine')
    expect(plural(1, 'lezione', 'lezioni')).toBe('1 lezione')
    expect(plural(3, 'lezione', 'lezioni')).toBe('3 lezioni')
    expect(plural(1, 'file', 'file')).toBe('1 file')
    expect(plural(4, 'file', 'file')).toBe('4 file')
  })
})

describe('displayName', () => {
  it('formats WhatsApp image filenames and leaves others unchanged', () => {
    expect(displayName('WhatsApp Image 2026-11-30 at 20.46.12 (1).jpeg')).toBe('Foto WhatsApp · 30 nov, 20:46')
    expect(displayName('WhatsApp Image 2026-12-02 at 08.05.33.jpg')).toBe('Foto WhatsApp · 2 dic, 08:05')
    expect(displayName('Schema_cuore.png')).toBe('Schema_cuore.png')
    expect(displayName('Slide lezione.pdf')).toBe('Slide lezione.pdf')
  })
})

describe('dates and labels', () => {
  it('omits current year and keeps past years in short date', () => {
    expect(formatShortDate('2026-12-02', NOW)).toBe('2 dic')
    expect(formatShortDate('2025-10-12', NOW)).toBe('12 ott 2025')
    expect(formatLongDayMonth('2026-11-30T10:00:00Z', NOW)).toBe('30 novembre')
  })

  it('derives human readable file type labels', () => {
    expect(fileTypeLabel(row({ nome: 'deck.pptx', tipo: 'slide' }))).toBe('Presentazione')
    expect(fileTypeLabel(row({ nome: 'slides.pdf', tipo: 'slide' }), true)).toBe('PDF di slide')
    expect(fileTypeLabel(row({ nome: 'libro.pdf', tipo: 'slide' }), false)).toBe('PDF')
    expect(fileTypeLabel(row({ nome: 'foto.jpg', tipo: 'immagine' }))).toBe('Foto')
    expect(fileTypeLabel(row({ nome: 'lezione.m4a', tipo: 'audio' }))).toBe('Audio')
    expect(fileTypeLabel(row({ nome: 'note.docx', tipo: 'testo' }))).toBe('Testo')
  })
})

describe('groupFiles', () => {
  it('groups by lesson descending, puts multi-lesson files only in the most recent, and unassigned at bottom', () => {
    const multi = row({
      impronta: '1'.repeat(64),
      nome: 'Multi.pdf',
      aggiunto_il: '2026-11-28T10:00:00Z',
      usi: 3,
      lezioni: [
        { id: 1, titolo: 'Prima', data: '2026-11-10', materia: 'Anatomia', pagine: [1, 2] },
        { id: 2, titolo: 'Recente', data: '2026-12-01', materia: 'Anatomia', pagine: [3, 4] },
        { id: 3, titolo: 'Media', data: '2026-11-20', materia: 'Anatomia', pagine: [5] },
      ],
    })
    const older = row({
      impronta: '2'.repeat(64),
      nome: 'Vecchio.pdf',
      aggiunto_il: '2026-11-10T10:00:00Z',
      usi: 1,
      lezioni: [{ id: 1, titolo: 'Prima', data: '2026-11-10', materia: 'Anatomia', pagine: null }],
    })
    const freshUnused = row({
      impronta: '3'.repeat(64),
      nome: 'Nuovo.pdf',
      aggiunto_il: '2026-12-01T10:00:00Z',
    })
    const oldUnused = row({
      impronta: '4'.repeat(64),
      nome: 'Passato.pdf',
      aggiunto_il: '2026-10-01T10:00:00Z',
    })

    const groups = groupFiles([oldUnused, older, multi, freshUnused], 'lezione', NOW)
    expect(groups.map((g) => g.title)).toEqual(['Recente', 'Prima', 'Non ancora in una lezione'])
    expect(groups[0].items).toHaveLength(1)
    expect(groups[0].items[0]).toMatchObject({ kind: 'file', otherLessonsCount: 2 })
    expect(groups[1].items).toHaveLength(1)
    expect(groups[1].items[0]).toMatchObject({ kind: 'file', file: { nome: 'Vecchio.pdf' } })
    expect(groups[2].items.map((i) => (i.kind === 'file' ? { nome: i.file.nome, isNew: i.isNew } : null))).toEqual([
      { nome: 'Nuovo.pdf', isNew: true },
      { nome: 'Passato.pdf', isNew: false },
    ])
  })

  it('collapses 2+ photos in a lesson and groups unassigned photos by day', () => {
    const lessonPhotos = [1, 2, 3].map((n) =>
      row({
        impronta: String(n).repeat(64),
        nome: `p${n}.jpg`,
        tipo: 'immagine',
        pagine_totali: 1,
        aggiunto_il: `2026-11-30T10:0${n}:00Z`,
        usi: 1,
        lezioni: [{ id: 5, titolo: 'Vasi', data: '2026-11-30', materia: 'Patologia', pagine: [1] }],
      }),
    )
    const singleLessonPhoto = row({
      impronta: '4'.repeat(64),
      nome: 'solo.jpg',
      tipo: 'immagine',
      pagine_totali: 1,
      aggiunto_il: '2026-11-29T10:00:00Z',
      usi: 1,
      lezioni: [{ id: 6, titolo: 'Cuore', data: '2026-11-29', materia: 'Patologia', pagine: [1] }],
    })
    const dayAPhotos = [5, 6].map((n) =>
      row({
        impronta: String(n).repeat(64),
        nome: `dayA_${n}.jpg`,
        tipo: 'immagine',
        pagine_totali: 1,
        aggiunto_il: `2026-12-01T1${n}:00:00Z`,
      }),
    )
    const dayBPhoto = row({
      impronta: '7'.repeat(64),
      nome: 'dayB.jpg',
      tipo: 'immagine',
      pagine_totali: 1,
      aggiunto_il: '2026-11-20T10:00:00Z',
    })

    const groups = groupFiles([...lessonPhotos, singleLessonPhoto, ...dayAPhotos, dayBPhoto], 'lezione', NOW)
    expect(groups).toHaveLength(3)
    expect(groups[0].fileCount).toBe(3)
    expect(groups[0].items).toHaveLength(1)
    expect(groups[0].items[0]).toMatchObject({ kind: 'photos', lessonId: 5, lessonTitle: 'Vasi' })
    if (groups[0].items[0].kind === 'photos') {
      expect(groups[0].items[0].files).toHaveLength(3)
    }
    expect(groups[1].items[0]).toMatchObject({ kind: 'file', file: { nome: 'solo.jpg' } })
    expect(groups[2].items).toHaveLength(2)
    expect(groups[2].items[0]).toMatchObject({ kind: 'photos' })
    expect(groups[2].items[1]).toMatchObject({ kind: 'file', file: { nome: 'dayB.jpg' } })
  })

  it('orders groups in tipo mode and keeps flat list in nessuno mode', () => {
    const items = [
      row({ impronta: '1'.repeat(64), nome: 't.txt', tipo: 'testo', aggiunto_il: '2026-11-01T10:00:00Z' }),
      row({ impronta: '2'.repeat(64), nome: 'a.m4a', tipo: 'audio', aggiunto_il: '2026-11-02T10:00:00Z' }),
      row({ impronta: '3'.repeat(64), nome: 'f1.jpg', tipo: 'immagine', aggiunto_il: '2026-11-03T10:00:00Z' }),
      row({ impronta: '4'.repeat(64), nome: 'f2.jpg', tipo: 'immagine', aggiunto_il: '2026-11-04T10:00:00Z' }),
      row({ impronta: '5'.repeat(64), nome: 's.pdf', tipo: 'slide', aggiunto_il: '2026-11-05T10:00:00Z' }),
    ]

    const byType = groupFiles(items, 'tipo', NOW)
    expect(byType.map((g) => g.title)).toEqual(['PDF e slide', 'Foto', 'Audio', 'Testo'])
    expect(byType[1].items[0].kind).toBe('photos')

    const flat = groupFiles(items, 'nessuno', NOW)
    expect(flat).toHaveLength(1)
    expect(flat[0].items.every((i) => i.kind === 'file')).toBe(true)
    expect(flat[0].items.map((i) => (i.kind === 'file' ? i.file.nome : ''))).toEqual([
      's.pdf',
      'f2.jpg',
      'f1.jpg',
      'a.m4a',
      't.txt',
    ])
  })
})
