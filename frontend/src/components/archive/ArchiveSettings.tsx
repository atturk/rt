import { useMemo } from 'react'

import { PanelChoice, PanelSection, PanelSwitch, ScreenSettings } from '@/components/shell/ScreenSettings'
import { usePreference } from '@/lib/preferences'
import type { ArchiveSort, GroupMode } from './grouping'

/** Come si vedono i file nell'Archivio. */
export type ArchiveView = { layout: 'elenco' | 'griglia'; thumbs: 'piccole' | 'medie' | 'grandi'; meta: boolean; sort: ArchiveSort; continueFiles: boolean; boards: boolean }
export const DEFAULT_ARCHIVE_VIEW: ArchiveView = { layout: 'elenco', thumbs: 'piccole', meta: true, sort: 'data', continueFiles: true, boards: true }

export function useArchiveView(): [ArchiveView, (patch: Partial<ArchiveView>) => void, () => void] {
  const [saved, setSaved] = usePreference<Partial<ArchiveView> | undefined>('archive.vista', undefined)
  const view = useMemo(() => ({ ...DEFAULT_ARCHIVE_VIEW, ...saved }), [saved])
  return [view, patch => setSaved({ ...view, ...patch }), () => setSaved(undefined)]
}

export function ArchiveSettingsPanel({ group, onGroup, onClose }: { group: GroupMode; onGroup: (group: GroupMode) => void; onClose: () => void }) {
  const [view, setView, resetView] = useArchiveView()
  return <ScreenSettings title="Impostazioni dell'archivio" testId="archive-settings" onClose={onClose}
    onReset={() => { resetView(); if (group !== 'lezione') onGroup('lezione') }}>
    <PanelSection title="File">
      <PanelChoice label="Vista" testId="archive-vista" value={view.layout} options={[['elenco', 'Elenco'], ['griglia', 'Griglia']]} onChange={layout => setView({ layout })} />
      <PanelChoice label="Miniature" testId="archive-miniature" value={view.thumbs} options={[['piccole', 'Piccole'], ['medie', 'Medie'], ['grandi', 'Grandi']]} onChange={thumbs => setView({ thumbs })} />
      <PanelSwitch id="archive-peso" label="Pagine e peso" checked={view.meta} onChange={meta => setView({ meta })} />
    </PanelSection>
    <PanelSection title="Ordine">
      <PanelChoice label="Raggruppa per" testId="archive-gruppi" value={group} options={[['lezione', 'Lezione'], ['tipo', 'Tipo'], ['nessuno', 'Nessuno']]} onChange={onGroup} />
      <PanelChoice label="Ordina per" testId="archive-ordine" value={view.sort} options={[['data', 'Data'], ['nome', 'Nome'], ['peso', 'Peso']]} onChange={sort => setView({ sort })} />
      <PanelSwitch id="archive-continuare" label="Mostra «Da continuare»" checked={view.continueFiles} onChange={continueFiles => setView({ continueFiles })}
        info="I file di cui hai usato solo una parte delle pagine." />
      <PanelSwitch id="archive-lavagne" label="Mostra «Lavagne»" checked={view.boards} onChange={boards => setView({ boards })}
        info="Le ultime lavagne delle lezioni in cima all'elenco, solo quelle con qualcosa dentro." />
    </PanelSection>
  </ScreenSettings>
}
