import { PanelChoice, PanelSection, PanelSwitch, ScreenSettings } from '@/components/shell/ScreenSettings'
import { useArchiveView } from './archiveView'
import type { GroupMode } from './grouping'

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
