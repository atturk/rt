import { useCallback, useState } from 'react'

import type { BoardStatus } from './sync'

export type BoardStatusView = { status: BoardStatus; devices: number }

export function useBoardStatus() {
  const [value, setValue] = useState<BoardStatusView>({ status: 'connecting', devices: 1 })
  const report = useCallback((status: BoardStatus, devices: number) => setValue({ status, devices }), [])
  return [value, report] as const
}
