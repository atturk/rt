import { describe, expect, it } from 'vitest'

import { renderDelimitedMath, repairLatexEscapes } from './math'

describe('renderDelimitedMath', async () => {
  it('renders only explicitly delimited math and preserves ordinary text', async () => {
    const root = document.createElement('article')
    root.innerHTML = String.raw`<p>La formula \(x^2 + \frac{a}{b}\) è utile; 2 parole e a/b restano testo.</p>`
    await renderDelimitedMath(root)
    expect(root.querySelectorAll('math')).toHaveLength(1)
    expect(root.querySelector('msup')).not.toBeNull()
    expect(root.querySelector('mfrac')).not.toBeNull()
    expect(root.textContent).toContain('è utile; 2 parole e a/b restano testo.')
  })

  it('ignores formulas inside inline and block code', async () => {
    const root = document.createElement('article')
    root.innerHTML = String.raw`<p><code>\(x^2\)</code> <span>\[a+b\]</span></p><pre>$$c+d$$</pre>`
    await renderDelimitedMath(root)
    expect(root.querySelectorAll('math')).toHaveLength(1)
    expect(root.querySelector('code')?.textContent).toBe('\\(x^2\\)')
    expect(root.querySelector('pre')?.textContent).toBe('$$c+d$$')
  })

  it('supports dollar display delimiters and common greek commands', async () => {
    const root = document.createElement('article')
    root.textContent = '$$\\alpha_{1} = \\sqrt{4}$$'
    await renderDelimitedMath(root)
    expect(root.querySelector('math')?.getAttribute('display')).toBe('block')
    expect(root.querySelector('mi')?.textContent).toBe('α')
    expect(root.querySelector('msqrt')).not.toBeNull()
  })

  it('leaves prices and lone dollars as text', async () => {
    const root = document.createElement('article')
    root.textContent = 'Costa 5$ e 10$, oppure da $5 a $10; la formula $x_1$ sì.'
    await renderDelimitedMath(root)
    expect(root.querySelectorAll('math')).toHaveLength(1)
    expect(root.textContent).toContain('Costa 5$ e 10$, oppure da $5 a $10; la formula ')
  })

  it('renders environments the old parser did not know, and shows invalid TeX without throwing', async () => {
    const root = document.createElement('article')
    root.textContent = String.raw`$$\begin{pmatrix} a & b \\ c & d \end{pmatrix}$$ e \(\frac{1}{\)`
    await renderDelimitedMath(root)
    expect(root.querySelector('math[display=block] mtable')).not.toBeNull()
    expect(root.querySelectorAll('math')).toHaveLength(1)
    expect(root.textContent).toContain(String.raw`\(\frac{1}{\)`)
  })
})

describe('repairLatexEscapes', () => {
  it('rimette la barra a \\frac, \\beta e \\theta mangiati dagli escape JSON', async () => {
    const broken = JSON.parse(String.raw`"\\sum_v\frac{|S_v|}{|S|} + \beta + \theta"`) as string
    expect(repairLatexEscapes(broken)).toBe(String.raw`\sum_v\frac{|S_v|}{|S|} + \beta + \theta`)
    const root = document.createElement('p')
    root.textContent = `$$${broken}$$`
    await renderDelimitedMath(root)
    expect(root.querySelector('mfrac')).not.toBeNull()
  })

  it('ripara \\trm in \\mathrm dentro le formule', () => {
    expect(repairLatexEscapes('\trm{RTX}')).toBe('\\mathrm{RTX}')
  })

  it('preserva gli a capo nelle formule su piu righe e ripara i comandi noti', async () => {
    expect(repairLatexEscapes('$$\na = b\n$$')).toBe('$$\na = b\n$$')
    expect(repairLatexEscapes('\na = b\n', true)).toBe('\na = b\n')
    expect(repairLatexEscapes('\nabla')).toBe('\\nabla')
    expect(repairLatexEscapes('\rho')).toBe('\\rho')
  })

  it('rimette la barra al posto dei caratteri di controllo (NUL, 0x05) e ai comandi scoperti delle lezioni salvate', async () => {
    const broken = JSON.parse(String.raw`"\u0000mathrm{K^+} + \u0005beta^0 + \u0000athrm{CO_2}"`) as string
    expect(repairLatexEscapes(broken)).toBe(String.raw`\mathrm{K^+} + \beta^0 + \mathrm{CO_2}`)
    expect(repairLatexEscapes('$beta^0/beta^0$')).toBe(String.raw`$\beta^0/\beta^0$`)
    expect(repairLatexEscapes('Q_{mathrm{cor}} = frac{a}{b} times 2')).toBe(String.raw`Q_{\mathrm{cor}} = \frac{a}{b} \times 2`)
    const root = document.createElement('p')
    root.textContent = 'ioni $mathrm{K^+}$ e acqua'
    await renderDelimitedMath(root)
    expect(root.querySelector('math')?.getAttribute('aria-label')).toBe(String.raw`\mathrm{K^+}`)
  })

  it('non cambia formule già corrette né parole che non sono comandi', () => {
    for (const source of [
      String.raw`$\mathrm{K^+}$`,
      String.raw`$$\begin{pmatrix} a & b \\ c & d \end{pmatrix}$$`,
      String.raw`$\text{beta test} + \mathrm{alpha}$`,
      '$T_{int}$',
      '$x_{max} + a to b + pi r^2$',
      '$betacarotene + alphabet + timestamp$',
    ]) {
      expect(repairLatexEscapes(source)).toBe(source)
    }
  })
})
