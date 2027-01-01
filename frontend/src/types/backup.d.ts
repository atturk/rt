export type BackupEvent =
  | { inizio: true; tipo?: 'backup' | 'copia' | 'esporta' | 'importa' }
  | { fase: 'database' | 'media' | 'config' | 'copia'; fatto: number; totale: number; tipo?: 'backup' | 'copia' | 'esporta' | 'importa' }
  | { fine: true; percorso: string; riepilogo?: string[]; avviso_chiave?: string; chiave_mancante?: boolean; tipo?: 'backup' | 'copia' | 'esporta' | 'importa' }
  | { errore: string; tipo?: 'backup' | 'copia' | 'esporta' | 'importa' }

export type OpenedFileItem = { token: string; name: string; size: number }

export type DesktopActionConfirmation = {
  titolo: string
  messaggio: string
  azione: string
  percorso: string
}

export type DiagnosticsCheck = {
  name: string
  status: 'ok' | 'warn' | 'fail'
  message: string
  fix?: string
}

export type DiagnosticsReport = {
  status: 'ok' | 'warn' | 'fail'
  riassunto: string
  percorso?: string
  controlli: DiagnosticsCheck[]
}

export type DesktopActionResult = {
  ok?: boolean
  errore?: string
  messaggio?: string
  percorso?: string
  copiato?: boolean
  login_code?: string
  conferma?: DesktopActionConfirmation
  diagnostica?: DiagnosticsReport
}

declare global {
  interface Window {
    __rtBackup?: (evento: BackupEvent) => void
    __rtNotice?: (messaggio: string) => void
    rtOpenedFiles?: (items: OpenedFileItem[]) => void
    rtNavigate?: (to: string) => void
    pywebview?: {
      api: {
        salva_copia_backup: (percorsoSnapshot: string) => Promise<{
          avviato?: boolean
          annullato?: boolean
          errore?: string
        }>
        chiave_backup?: (copia?: boolean) => Promise<{ ok?: boolean; chiave?: string; errore?: string }>
        usa_chiave_backup?: (chiave: string) => Promise<{ ok?: boolean; errore?: string }>
        mostra_esportazione?: () => Promise<void> | void
        riavvia_dopo_importazione?: () => Promise<void> | void
        apri_aggiornamento?: () => Promise<void> | void
        apri_guida?: (percorso?: string) => Promise<{ ok?: boolean; errore?: string }>
        apri_lavagna?: (lessonId: number) => Promise<{ ok?: boolean; errore?: string }>
        segui_lavagna?: (lessonId: number) => Promise<void> | void
        /** Solo nella finestra separata della lavagna. */
        apri_in_rt?: (percorso: string) => Promise<{ ok?: boolean; errore?: string }>
        badge?: (count: number) => Promise<void> | void
        notifica?: (titolo: string, testo: string, percorso?: string | null) => Promise<void> | void
        file_in_attesa?: () => Promise<OpenedFileItem[]> | OpenedFileItem[]
        importa_collezione?: (token: string) => Promise<{ ok?: boolean; errore?: string }> | { ok?: boolean; errore?: string }
        azioni_avanzate?: () => Promise<string[]> | string[]
        azione_avanzata?: (nome: string) => Promise<DesktopActionResult> | DesktopActionResult
        conferma_azione?: (azione: string, percorso: string) => Promise<DesktopActionResult> | DesktopActionResult
        nuovo_accesso?: () => Promise<{ login_code?: string; errore?: string }> | { login_code?: string; errore?: string }
      }
    }
  }
}
