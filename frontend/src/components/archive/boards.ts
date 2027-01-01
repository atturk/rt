import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { api, unwrap } from '@/api/client'
import type { components } from '@/api/schema'

export type BoardSummary = components['schemas']['BoardSummary']

/** Lavagne con qualcosa dentro, dalla più recente, filtrate come i file (materia e ricerca). */
export function useArchiveBoards(materia: string, query: string) {
  const boards = useQuery({
    queryKey: ['boards', 'list'],
    queryFn: () => unwrap(api.GET('/api/v1/boards')),
  })
  const needle = query.trim().toLocaleLowerCase('it')
  const list = useMemo(
    () =>
      (boards.data ?? []).filter(
        (b) =>
          (!materia || b.materia === materia) &&
          (!needle || `${b.titolo} ${b.argomenti}`.toLocaleLowerCase('it').includes(needle)),
      ),
    [boards.data, materia, needle],
  )
  return { boards: list, isPending: boards.isPending }
}
