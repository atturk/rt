import { useQueryClient } from '@tanstack/react-query'
import { Check, Heart, MessagesSquare, Send, Share2, Users, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { api } from '@/api/client'
import { useSystemInfo } from '@/api/settings'
import { SettingsInfoButton, SettingsPage } from '@/components/settings/ui'
import { buttonVariants } from '@/components/ui/button-variants'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { usePreference } from '@/lib/preferences'
import { cn } from '@/lib/utils'

function SupportCard({
  testId,
  icon: Icon,
  iconClassName,
  iconFill = false,
  title,
  titleExtra,
  info,
  description,
  actions,
}: {
  testId: string
  icon: LucideIcon
  iconClassName?: string
  iconFill?: boolean
  title: string
  titleExtra?: ReactNode
  info: string
  description: string
  actions: ReactNode
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground',
            iconClassName,
          )}
          aria-hidden
        >
          <Icon className={cn('size-5', iconFill && 'fill-current')} />
        </span>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-body font-medium text-foreground">{title}</span>
            <SettingsInfoButton label={title} info={info} />
            {titleExtra}
          </div>
          <p className="text-meta text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="flex shrink-0 pl-12 sm:pl-0">{actions}</div>
    </div>
  )
}

/** Pagina Impostazioni › Supporta RT: i tre modi per sostenere RT (condivisione PDF, community, donazioni). */
export function SupportSettingsPage() {
  const queryClient = useQueryClient()
  const info = useSystemInfo().data
  const donazioniUrl = info?.donazioni_url ?? ''
  const telegramUrl = info?.community_telegram_url ?? ''
  const discordUrl = info?.community_discord_url ?? ''

  const [pdfQr, setPdfQr] = usePreference('pdf.qr-sito', true)
  const [thanked, setThanked] = useState(false)

  const sendEvent = (event: 'donated' | 'already_donated') => {
    queryClient.setQueryData(['support-prompt'], (old: { visible?: boolean; url?: string } | undefined) => ({
      url: old?.url ?? donazioniUrl,
      visible: false,
    }))
    void api.POST('/api/v1/system/support-prompt', { body: { event } }).catch(() => {})
  }
  const handleDonateClick = () => sendEvent('donated')
  const handleAlreadyDonated = () => {
    sendEvent('already_donated')
    setThanked(true)
  }

  return (
    <SettingsPage title="Supporta RT">
      <div className="max-w-xl space-y-6">
        <div className="flex items-start gap-3.5">
          <div
            className="flex size-11 shrink-0 items-center justify-center rounded-[11px] bg-blue-600 text-white shadow-sm"
            aria-hidden
          >
            <Heart className="size-[22px] fill-current" />
          </div>
          <div className="space-y-1">
            <h3 className="text-heading font-semibold">RT è fatto da uno studente, per gli studenti</h3>
            <p className="text-body text-muted-foreground">
              È gratuito e senza abbonamenti. Puoi aiutarlo in tre modi.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <SupportCard
            testId="support-share"
            icon={Share2}
            title="Condividi i file fatti con RT"
            titleExtra={
              pdfQr && (
                <Tooltip content="Attivo" describe={false}>
                  {(trigger) => (
                    <span
                      {...trigger}
                      role="img"
                      aria-label="Attivo"
                      className="inline-flex shrink-0 items-center text-success"
                    >
                      <Check className="size-4" aria-hidden />
                    </span>
                  )}
                </Tooltip>
              )
            }
            info="Nella prima pagina dei PDF esportati RT mette un logo piccolo con un QR che porta al sito di RT. Non copre il testo. Quando condividi appunti e riassunti, chi li riceve può scoprire RT."
            description="Lascia il piccolo logo «Rielaborato con RT» nei PDF che condividi."
            actions={
              <Switch
                id="support-pdf-qr"
                label="Logo e QR di RT nei PDF"
                checked={pdfQr}
                onChange={setPdfQr}
              />
            }
          />

          {(telegramUrl || discordUrl) && (
            <SupportCard
              testId="support-community"
              icon={Users}
              title="Aiuta altri studenti"
              info="Nei gruppi Telegram e Discord di RT gli utenti si aiutano a vicenda: configurazione, chiavi, dubbi sull'uso. Basta entrare e rispondere quando sai la risposta."
              description="Rispondi alle domande di chi usa RT."
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {telegramUrl && (
                    <a
                      href={telegramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="support-telegram"
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      <Send aria-hidden />
                      Telegram
                    </a>
                  )}
                  {discordUrl && (
                    <a
                      href={discordUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="support-discord"
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      <MessagesSquare aria-hidden />
                      Discord
                    </a>
                  )}
                </div>
              }
            />
          )}

          {donazioniUrl && (
            <SupportCard
              testId="support-donate"
              icon={Heart}
              iconClassName="bg-blue-600 text-white shadow-sm"
              iconFill
              title="Dona"
              info="RT è gratuito: usi le tue chiavi e paghi solo quello che consumi dal fornitore. Lo sviluppo va avanti grazie alle donazioni. Il pagamento si apre nel browser, con carta o PayPal, su Ko-fi."
              description="Una donazione, anche piccola, aiuta a tenerlo vivo."
              actions={
                <div className="flex flex-col items-start gap-1.5 sm:items-end">
                  <a
                    href={donazioniUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleDonateClick}
                    className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-2 text-body font-semibold text-white shadow-sm hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <Heart className="size-4 shrink-0 fill-current" aria-hidden />
                    Dona con Ko-fi
                  </a>
                  {thanked ? (
                    <p className="text-meta text-muted-foreground" role="status" data-testid="support-thanks">
                      Grazie!
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={handleAlreadyDonated}
                      data-testid="support-already-donated"
                      className="cursor-pointer rounded-sm text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Ho già donato
                    </button>
                  )}
                </div>
              }
            />
          )}
        </div>
      </div>
    </SettingsPage>
  )
}
