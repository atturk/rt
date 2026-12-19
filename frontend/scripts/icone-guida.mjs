#!/usr/bin/env node
/**
 * Icone della guida: per ogni segnaposto «:icona-<nome>:» nelle pagine di docs/guida/*.md
 * scrive docs/guida/icone/<nome>.svg, ricavato dallo stesso componente lucide-react usato
 * nell'app. <nome> è il nome lucide in kebab-case (Brain → brain, ShieldCheck → shield-check);
 * il suffisso «-piena» dà l'icona riempita (come <Play className="fill-current" />).
 *
 * Uso: node scripts/icone-guida.mjs           scrive i file
 *      node scripts/icone-guida.mjs --check   esce con 1 se un file manca o è diverso
 *
 * Lo stesso controllo gira nei test (src/lib/guideIcons.test.ts).
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as lucide from 'lucide-react'

const here = dirname(fileURLToPath(import.meta.url))
const guida = join(here, '..', '..', 'docs', 'guida')
const cartella = join(guida, 'icone')

export const SEGNAPOSTO = /:icona-([a-z0-9]+(?:-[a-z0-9]+)*):/g

export function nomeComponente(nome) {
  return nome.replace(/-piena$/, '').split('-').map((p) => p[0].toUpperCase() + p.slice(1)).join('')
}

export function svgIcona(nome) {
  const Icona = lucide[nomeComponente(nome)]
  if (!Icona) return null
  const piena = nome.endsWith('-piena')
  return renderToStaticMarkup(createElement(Icona, { 'aria-hidden': true, ...(piena ? { fill: 'currentColor' } : {}) })) + '\n'
}

function nomiUsati() {
  const nomi = new Set()
  for (const f of readdirSync(guida)) {
    if (!f.endsWith('.md')) continue
    for (const m of readFileSync(join(guida, f), 'utf8').matchAll(SEGNAPOSTO)) nomi.add(m[1])
  }
  return [...nomi].sort()
}

const check = process.argv.includes('--check')
let errori = 0
mkdirSync(cartella, { recursive: true })
for (const nome of nomiUsati()) {
  const svg = svgIcona(nome)
  const file = join(cartella, `${nome}.svg`)
  if (!svg) {
    console.error(`Icona sconosciuta in lucide-react: ${nome}`)
    errori++
    continue
  }
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== svg) {
      console.error(`Da rigenerare: icone/${nome}.svg`)
      errori++
    }
  } else {
    writeFileSync(file, svg)
  }
}
process.exit(errori ? 1 : 0)
