export type RebuildMode = 'missing' | 'all' | 'zero'

const PHASES = ['prepare', 'outline', 'rewrite', 'review', 'build'] as const

/** Quante fasi rifà la scelta: lo dice il numerino accanto alla Verifica. */
export function rebuildPhaseCount(mode: RebuildMode, withReview: boolean, statuses: Record<string, string>, freshSources: boolean) {
  const keep = (phase: string) => withReview || phase !== 'review'
  if (mode === 'zero') return PHASES.filter(keep).length
  if (mode === 'all' || freshSources) return PHASES.filter((p) => p !== 'prepare').filter(keep).length
  return PHASES.filter(keep).filter((p) => statuses[p] !== 'VALID').length
}
