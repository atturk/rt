import { vi } from 'vitest'

import type { SessionQueue } from './LightweightSession'

/** Posto nel ripasso per i test della singola domanda. */
export function testQueue(overrides: Partial<SessionQueue> = {}): SessionQueue {
  return {
    lessonTitle: 'Emogasanalisi', position: 1, total: 3, hasMore: true, postponing: false, deleting: false,
    practice: true, seen: false, refill: false,
    onAdvance: vi.fn(), onSkip: vi.fn(), onRemove: vi.fn(), onDelete: vi.fn(), onReplace: vi.fn(), onReviewed: vi.fn(),
    onEnd: vi.fn(), onEvaluationLock: vi.fn(), onAnswerComplete: vi.fn(), onProgress: vi.fn(),
    ...overrides,
  }
}
