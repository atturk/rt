/**
 * Excalidraw 0.18.1 (MIT) con le correzioni che servono alla lavagna di RT. Si parte dalla sua
 * build «dev», leggibile, che poi minifica Vite. Ogni correzione deve trovare il suo punto una
 * volta sola: se una versione nuova cambia quel codice la build si ferma, invece di perderla.
 */
import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const PACKAGE = fileURLToPath(new URL('../node_modules/@excalidraw/excalidraw/dist/dev/', import.meta.url))
const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const FONTS_PATH = 'lavagna/fonts/'
/** Xiaolai serve solo per il cinese scritto a mano e pesa 13 MB. */
const SKIPPED_FONTS = new Set(['Xiaolai'])

type Fix = { why: string; from: string; to: string }

const INDEX: Fix[] = [
  { why: 'Il riquadro basso ma largo tiene i comandi da schermo grande: conta solo la larghezza',
    from: 'width < MQ_MAX_WIDTH_PORTRAIT || height < MQ_MAX_HEIGHT_LANDSCAPE && width < MQ_MAX_WIDTH_LANDSCAPE',
    to: 'width < MQ_MAX_WIDTH_PORTRAIT' },
  { why: 'Pinch con due dita anche con la penna attiva',
    from: 'this.state.activeTool.type === "freedraw" && this.state.penMode ? 1 : distance2',
    to: 'distance2' },
  { why: 'In modalità penna un dito sposta il foglio',
    from: 'isHandToolActive(this.state) || this.state.viewModeEnabled))) {',
    to: 'isHandToolActive(this.state) || this.state.viewModeEnabled || (event.pointerType === "touch" && this.state.penMode && !["selection","text","image"].includes(this.state.activeTool.type))))) {' },
  { why: 'Il palmo già appoggiato non diventa un gesto quando arriva la penna',
    from: '  updateGestureOnPointerDown(event) {\n',
    to: '  updateGestureOnPointerDown(event) {\n    if (event.pointerType === "pen") { gesture.pointers.clear(); }\n' },
  { why: 'Usa anche i punti intermedi della penna (raccolti in penInput.ts)',
    from: `            mutateElement(
              newElement2,
              {
                points: [...points, pointFrom(dx, dy)],
                pressures
              },`,
    to: `            const rtExtra = (globalThis.__rtBoard?.penPoints?.splice(0) || []).map((c) => { const k = viewportCoordsToSceneCoords(c, this.state); return [k.x - newElement2.x, k.y - newElement2.y, c.pressure]; });
            // I punti della penna arrivano solo da penInput.ts: quello dell'evento può essere vecchio o già scartato.
            if (!rtExtra.length && event.pointerType === "pen" && globalThis.__rtBoard) return;
            mutateElement(
              newElement2,
              {
                points: rtExtra.length ? [...points, ...rtExtra.map((k) => pointFrom(k[0], k[1]))] : [...points, pointFrom(dx, dy)],
                pressures: newElement2.simulatePressure ? pressures : rtExtra.length ? [...newElement2.pressures, ...rtExtra.map((k) => k[2])] : pressures
              },` },
  { why: 'Alzando la penna la pressione è 0: il tratto non deve finire con un punto sottile',
    from: 'const pressures = newElement2.simulatePressure ? [] : [...newElement2.pressures, childEvent.pressure];',
    to: 'const pressures = newElement2.simulatePressure ? [] : [...newElement2.pressures, childEvent.pressure || newElement2.pressures.at(-1) || 0.5];' },
  { why: 'La penna non chiude da sola un tratto che finisce vicino a dove è cominciato (una «u» diventava «o»)',
    from: 'if (multiPointElement.type === "line" || multiPointElement.type === "freedraw") {',
    to: 'if (multiPointElement.type === "line") {' },
  { why: 'La gomma toglie le scritte, mai le immagini sotto',
    from: `        for (const element of elements) {
          if (element.locked) {
            return;
          }
          if (event.altKey) {`,
    to: `        for (const element of elements) {
          if (element.locked) {
            return;
          }
          if (element.type === "image") {
            continue;
          }
          if (event.altKey) {` },
  { why: 'La gomma non si allarga al gruppo se contiene un\'immagine',
    from: 'if (didChange && element.groupIds?.length) {',
    to: 'if (didChange && element.groupIds?.length && !nonDeletedElements.some((k) => k.type === "image" && k.groupIds.includes(element.groupIds.at(-1)))) {' },
  { why: 'Doppio tocco: il ritaglio si apre subito anche se l\'immagine ha scritte raggruppate',
    from: `      if (selectedElements.length === 1 && isImageElement(selectedElements[0])) {
        this.startImageCropping(selectedElements[0]);
        return;
      }
      resetCursor(this.interactiveCanvas);`,
    to: `      const rtImage = this.getElementAtPosition(sceneX, sceneY);
      if (rtImage && isImageElement(rtImage)) {
        this.rtCrop(rtImage.id);
        return;
      }
      resetCursor(this.interactiveCanvas);` },
  { why: 'Ritaglio e azioni richiamabili dai pulsanti di RT',
    from: '    __publicField(this, "startImageCropping", (image) => {',
    to: `    __publicField(this, "rtCrop", (id) => {
      const image = this.scene.getNonDeletedElementsMap().get(id);
      if (!image || image.locked) return;
      this.setState({ selectedElementIds: { [id]: true }, selectedGroupIds: {}, editingGroupId: image.groupIds[0] ?? null });
      this.startImageCropping(image);
    });
    __publicField(this, "startImageCropping", (image) => {` },
  { why: 'Ritaglio e azioni richiamabili dai pulsanti di RT (API)',
    from: '        updateScene: this.updateScene,\n        updateLibrary:',
    to: `        rtCrop: this.rtCrop,
        rtRedrawTexts: async () => {
          await Fonts.loadElementsFonts(this.scene.getNonDeletedElements());
          if (this.unmounted) return;
          this.scene.getNonDeletedElements().forEach((element) => {
            if (!isTextElement(element)) return;
            ShapeCache.delete(element);
            const container = element.containerId && this.scene.getNonDeletedElementsMap().get(element.containerId);
            if (container) ShapeCache.delete(container);
          });
          this.scene.triggerUpdate();
        },
        rtAction: (name) => this.actionManager.executeAction(this.actionManager.actions[name]),
        updateScene: this.updateScene,
        updateLibrary:` },
  { why: 'Il pulsante immagine (9) apre il menu di RT',
    from: `      const nextActiveTool = updateActiveTool(this.state, tool);
      if (nextActiveTool.type === "hand") {`,
    to: `      if (tool.type === "image" && globalThis.__rtBoard?.onImage) {
        globalThis.__rtBoard.onImage();
        return;
      }
      const nextActiveTool = updateActiveTool(this.state, tool);
      if (nextActiveTool.type === "hand") {` },
  { why: '«?» apre la pagina della Guida di RT',
    from: '  perform: (_elements, appState, _, { focusContainer }) => {\n    if (appState.openDialog?.name === "help") {',
    to: `  perform: (_elements, appState, _, { focusContainer }) => {
    if (globalThis.__rtBoard?.onHelp) {
      globalThis.__rtBoard.onHelp();
      return false;
    }
    if (appState.openDialog?.name === "help") {` },
  { why: 'Tratto fine per scrivere in piccolo',
    from: `        options: [
          {
            value: STROKE_WIDTH.thin,`,
    to: `        options: [
          {
            value: 0.5,
            text: "Fine",
            icon: /* @__PURE__ */ jsx34("svg", { viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeLinecap: "round", children: /* @__PURE__ */ jsx34("path", { d: "M4.167 10h11.666", strokeWidth: 0.6 }) }),
            testId: "strokeWidth-fine"
          },
          {
            value: STROKE_WIDTH.thin,` },
  { why: 'Forme sempre pulite: niente «Imprecisione»',
    from: `      renderAction("changeStrokeStyle"),
      renderAction("changeSloppiness")`,
    to: '      renderAction("changeStrokeStyle")' },
  { why: 'Niente Mermaid né generazione con IA nel menu degli strumenti',
    from: `            /* @__PURE__ */ jsx70("div", { style: { margin: "6px 0", fontSize: 14, fontWeight: 600 }, children: "Generate" }),
            app.props.aiEnabled !== false && /* @__PURE__ */ jsx70(TTDDialogTriggerTunnel.Out, {}),
            /* @__PURE__ */ jsx70(
              DropdownMenu_default.Item,
              {
                onSelect: () => app.setOpenDialog({ name: "ttd", tab: "mermaid" }),
                icon: mermaidLogoIcon,
                "data-testid": "toolbar-embeddable",
                children: t("toolBar.mermaidToExcalidraw")
              }
            ),
`,
    to: '' },
  { why: '«Svuota la tela» tiene spessore, colori e forme pulite scelti',
    from: '        ...getDefaultAppState(),\n        files: {},\n        theme: appState.theme,\n        penMode:',
    to: `        ...getDefaultAppState(),
        ...Object.fromEntries(Object.entries(appState).filter(([key]) => key.startsWith("currentItem"))),
        files: {},
        theme: appState.theme,
        penMode:` },
  { why: 'Mermaid (parecchi MB) resta fuori dalla build: finestra',
    from: '      api: import("@excalidraw/mermaid-to-excalidraw")',
    to: '      api: new Promise(() => {})' },
  { why: 'Mermaid (parecchi MB) resta fuori dalla build: incolla',
    from: 'if (data.text && isMaybeMermaidDefinition(data.text)) {\n            const api = await import("@excalidraw/mermaid-to-excalidraw");',
    to: 'if (false) {\n            const api = null;' },
  { why: 'YouTube vuole sapere da quale sito arriva la richiesta; basta l\'origine, non l\'indirizzo della pagina',
    from: 'referrerPolicy: "no-referrer-when-downgrade"',
    to: 'referrerPolicy: "strict-origin"' },
]

/** Il disegno sul foglio sta in un file a parte, che si riconosce dal contenuto: il nome cambia con la versione. */
const RENDER_MARK = 'var IMAGE_INVERT_FILTER = '
const RENDER: Fix[] = [
  { why: 'Nel tema scuro le foto restano coi loro colori anche in Safari e nell\'app del Mac, dove manca context.filter; rimpicciolite, le scritte dentro restano leggibili',
    from: `        context.drawImage(
          img,
          x,
          y,
          width,`,
    to: `        context.imageSmoothingQuality = "high";
        context.drawImage(
          !renderConfig.isExporting && shouldResetImageFilter(element, renderConfig, appState) && globalThis.__rtProtectImage?.(img) || img,
          x,
          y,
          width,` },
]

const ITALIAN: Fix[] = [
  { why: 'In RT si incorporano solo video', from: 'embeddable: "Incorporamento Web"', to: 'embeddable: "Video"' },
  { why: 'In RT si incorporano solo video', from: 'embeddable: "Fare click e trascina per creare un incorporamento web"',
    to: 'embeddable: "Trascina per disegnare il riquadro, poi incolla il link di YouTube o Vimeo"' },
]

/** Le voci che la traduzione italiana di Excalidraw lascia in inglese. */
function addItalian(code: string): string {
  const extra = JSON.parse(readFileSync(join(SCRIPTS, 'excalidraw-italiano.json'), 'utf-8')) as Record<string, Record<string, unknown>>
  return code + Object.entries(extra).map(([section, texts]) => {
    if (!new RegExp(`^var ${section} = `, 'm').test(code)) return `\nexport const ${section} = ${JSON.stringify(texts)};`
    return Object.entries(texts).map(([key, text]) => {
      const target = `${section}[${JSON.stringify(key)}]`
      return typeof text === 'object' ? `\n${target} = { ...${target}, ...${JSON.stringify(text)} };` : `\n${target} = ${JSON.stringify(text)};`
    }).join('')
  }).join('')
}

function apply(code: string, fixes: Fix[]): string {
  for (const { why, from, to } of fixes) {
    if (code.split(from).length !== 2) throw new Error(`Excalidraw: correzione non applicabile, «${why}»`)
    code = code.replace(from, () => to)
  }
  return code
}

let rendered = false

export function patchExcalidraw(id: string, code: string): string | null {
  const file = id.split('?')[0].replaceAll('\\', '/')
  if (!file.includes('/@excalidraw/excalidraw/dist/dev/')) return null
  if (file.endsWith('/dist/dev/index.js')) return apply(code, INDEX)
  if (code.includes(RENDER_MARK)) { rendered = true; return apply(code, RENDER) }
  if (/\/locales\/it-IT-[^/]+\.js$/.test(file)) return addItalian(apply(code, ITALIAN))
  return null
}

function fontFiles(): string[] {
  return readdirSync(join(PACKAGE, 'fonts'), { withFileTypes: true })
    .filter((family) => family.isDirectory() && !SKIPPED_FONTS.has(family.name))
    .flatMap((family) => readdirSync(join(PACKAGE, 'fonts', family.name)).map((name) => `${family.name}/${name}`))
}

export const excalidrawAlias = [
  { find: /^@excalidraw\/excalidraw$/, replacement: join(PACKAGE, 'index.js') },
  { find: /^@excalidraw\/excalidraw\/index\.css$/, replacement: join(PACKAGE, 'index.css') },
]

/** Nel nome del plugin: se le correzioni cambiano, Vite rifà la copia di Excalidraw che tiene da parte in sviluppo. */
const VERSION = createHash('sha256').update(JSON.stringify([INDEX, RENDER, ITALIAN])).digest('hex').slice(0, 8)

export function excalidrawForRt(): Plugin {
  return {
    name: `rt-excalidraw-${VERSION}`,
    enforce: 'pre',
    transform(code, id) {
      const patched = patchExcalidraw(id, code)
      return patched === null ? null : { code: patched, map: null }
    },
    // I font si caricano per percorso a runtime (EXCALIDRAW_ASSET_PATH): senza copia locale andrebbero su un CDN.
    generateBundle() {
      if (!rendered) throw new Error('Excalidraw: manca il file che disegna sul foglio')
      for (const file of fontFiles()) {
        this.emitFile({ type: 'asset', fileName: FONTS_PATH + file, source: readFileSync(join(PACKAGE, 'fonts', file)) })
      }
      this.emitFile({ type: 'asset', fileName: 'lavagna/LICENZA-Excalidraw.txt',
        source: readFileSync(join(SCRIPTS, 'excalidraw-licenza.txt')) })
    },
    configureServer(server) {
      const known = new Set(fontFiles())
      server.middlewares.use(`/${FONTS_PATH.slice(0, -1)}`, (req, res, next) => {
        const file = (req.url ?? '').slice(1).split('?')[0]
        if (!known.has(file)) return next()
        res.setHeader('Content-Type', 'font/woff2')
        createReadStream(join(PACKAGE, 'fonts', file)).pipe(res)
      })
    },
  }
}
