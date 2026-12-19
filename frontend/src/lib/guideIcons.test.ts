import { describe, expect, it } from 'vitest'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as lucide from 'lucide-react'

// Le icone mostrate nella guida devono essere le stesse dei pulsanti dell'app:
// docs/guida/icone/<nome>.svg = il componente lucide-react <Nome> (vedi scripts/icone-guida.mjs).
const pages = import.meta.glob('../../../docs/guida/*.md', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const svgs = import.meta.glob('../../../docs/guida/icone/*.svg', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const svgByName = new Map(Object.entries(svgs).map(([p, s]) => [p.replace(/^.*\/(.+)\.svg$/, '$1'), s]))

const used = new Set<string>()
for (const text of Object.values(pages)) {
  for (const m of text.matchAll(/:icona-([a-z0-9]+(?:-[a-z0-9]+)*):/g)) used.add(m[1])
}

function expected(name: string): string | null {
  const component = name.replace(/-piena$/, '').split('-').map((p) => p[0].toUpperCase() + p.slice(1)).join('')
  const Icon = (lucide as unknown as Record<string, ComponentType<Record<string, unknown>> | undefined>)[component]
  if (!Icon) return null
  const fill = name.endsWith('-piena') ? { fill: 'currentColor' } : {}
  return renderToStaticMarkup(createElement(Icon, { 'aria-hidden': true, ...fill })) + '\n'
}

describe('icone della guida', () => {
  it('le pagine usano icone', () => {
    expect(used.size).toBeGreaterThan(0)
  })
  it.each([...used].sort())('%s.svg è l’icona lucide-react dell’app (npm run icone-guida per rigenerare)', (name) => {
    const want = expected(name)
    expect(want, `lucide-react non ha l'icona ${name}`).not.toBeNull()
    expect(svgByName.get(name)).toBe(want)
  })
  it('nessun file in docs/guida/icone che le pagine non usano', () => {
    expect([...svgByName.keys()].filter((n) => !used.has(n))).toEqual([])
  })
})
