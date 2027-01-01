import { recentExportItems } from './recentExports'

it('dice che cosa si riapre e quando è stato preparato', () => {
  const at = (day: number, hour: number) => new Date(2027, 0, day, hour, 14).toISOString()
  const base = { id: 'x', name: 'lezione', size: 2048, skipped: 0 }
  const items = recentExportItems([
    { ...base, lesson_id: 1, format: 'zip', files: 1, created_at: at(2, 9) },
    { ...base, lesson_id: null, format: 'pdf', files: 3, created_at: at(1, 22) },
  ], new Date(2027, 0, 2, 10))
  expect(items.map((item) => item.label)).toEqual(['Riapri .rt delle 09:14', 'Riapri 3 PDF di ieri, 22:14'])
})
