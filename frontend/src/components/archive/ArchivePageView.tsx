import { useState } from 'react'

import { pageImageUrl } from '@/api/archive'
import { cn } from '@/lib/utils'

export function ArchivePageView({ sha, page, version, fit = true, loading }: {
  sha: string
  page: number
  version?: number
  fit?: boolean
  loading?: 'lazy' | 'eager'
}) {
  const src = pageImageUrl(sha, page, version)
  const [failedSrc, setFailedSrc] = useState<string>()

  return (
    <div className={cn('flex justify-center rounded-lg border bg-muted/30 p-2', fit && 'max-h-[min(70vh,640px)] overflow-auto')}>
      {failedSrc === src ? (
        <p role="status" className="p-2 text-meta text-muted-foreground">Pagina non disponibile.</p>
      ) : (
        <img
          key={src}
          className={cn('max-w-full object-contain', fit && 'max-h-[calc(min(70vh,640px)-1rem)]')}
          src={src}
          alt={`Pagina ${page}`}
          loading={loading}
          onError={() => setFailedSrc(src)}
        />
      )}
    </div>
  )
}
