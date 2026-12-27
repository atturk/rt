import { useMemo } from 'react'

import { useSettings } from '@/api/settings'
import { resolveStatusOrder, type CustomStudyStatus } from '@/components/study/studyProgress'

/** Stati personalizzati nell'ordine scelto in Impostazioni › Stati delle unità. */
export function useStudyStatuses(): CustomStudyStatus[] {
  const settings = useSettings().data
  const raw = settings?.stati_studio as CustomStudyStatus[] | undefined
  const savedOrder = settings?.ordine_stati_studio as string[] | undefined
  return useMemo(() => {
    const statuses = raw ?? []
    const order = resolveStatusOrder(statuses, savedOrder ?? [])
    return [...statuses].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  }, [raw, savedOrder])
}
