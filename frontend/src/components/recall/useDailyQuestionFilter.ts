import { useEffect, useState } from 'react'

import type { Schemas } from '@/api/client'
import { useDailyQuestions, type DailyQuestionFilters } from '@/api/dailyReview'
import type { Lesson } from '@/lib/format'
import { matchesQuery } from '@/lib/lessonSearch'

export type ReviewFilters = Omit<DailyQuestionFilters, 'q'> & {
  lesson: string
  date: string
  question: string
}

export type ReviewResult = Schemas['DailyQuestionMatch'] & { lesson: Lesson }

export function reviewQuestionKey(lessonId: number, questionId: string) {
  return `${lessonId}:${questionId}`
}

/** I filtri sulle domande li applica l'API; materia, docente, titolo e data della lezione si filtrano qui, senza richieste. */
export function useDailyQuestionFilter(filters: ReviewFilters, lessons: Lesson[] | undefined, enabled: boolean) {
  const [question, setQuestion] = useState(filters.question)
  useEffect(() => {
    const timeout = window.setTimeout(() => setQuestion(filters.question), 180)
    return () => window.clearTimeout(timeout)
  }, [filters.question])

  const query = useDailyQuestions({
    visibility: filters.visibility, schedule: filters.schedule, outcome: filters.outcome, q: question.trim(),
  }, enabled)
  const scoped = new Map((lessons ?? [])
    .filter(lesson => (!filters.date || lesson.data.slice(0, 10) === filters.date) && matchesQuery(lesson, filters.lesson))
    .map(lesson => [lesson.id, lesson]))
  const results: ReviewResult[] = (enabled ? query.data?.items ?? [] : []).flatMap(item => {
    const lesson = scoped.get(item.lesson_id)
    return lesson ? [{ ...item, lesson }] : []
  })
  return {
    results,
    pending: enabled && (question !== filters.question || query.isPending),
    error: query.error,
    retry: () => { if (query.isError) void query.refetch() },
  }
}
