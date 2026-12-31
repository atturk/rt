import { useQueries } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, unwrap } from '@/api/client'
import { recallKeys, type RecallAnswerRecord, type RecallQuestion } from '@/api/recall'
import type { Lesson } from '@/lib/format'
import { matchesQuery, normalizeText } from '@/lib/lessonSearch'

export type ReviewFilters = {
  lesson: string
  date: string
  visibility: 'seen' | 'unseen' | 'all'
  schedule: 'due' | 'all'
  outcome: 'sbagliata' | 'corretta' | 'all'
  question: string
}

export type ReviewResult = {
  lesson: Lesson
  question: RecallQuestion
  due: boolean
  seen: boolean
  outcome: RecallQuestion['outcome']
}

export function reviewQuestionKey(lessonId: number, questionId: string) {
  return `${lessonId}:${questionId}`
}

function questionOutcome(question: RecallQuestion, answer: RecallAnswerRecord | undefined): RecallQuestion['outcome'] {
  if (!answer) return question.outcome
  if (answer.dont_know || answer.answer_text === '[Non lo so]') return 'sbagliata'
  if (answer.outcome) return answer.outcome
  if (question.type === 'quiz' && question.correct_index != null && answer.answer_text) {
    return question.options?.[question.correct_index] === answer.answer_text ? 'corretta' : 'sbagliata'
  }
  return question.outcome
}

export function useDailyQuestionFilter(filters: ReviewFilters, lessons: Lesson[] | undefined, dueIds: ReadonlySet<string>, enabled: boolean) {
  const [settled, setSettled] = useState(filters)
  useEffect(() => {
    const timeout = window.setTimeout(() => setSettled(filters), 180)
    return () => window.clearTimeout(timeout)
  }, [filters])

  const scoped = enabled ? (lessons ?? []).filter(lesson =>
    lesson.recall_questions > 0 &&
    (!settled.date || lesson.data.slice(0, 10) === settled.date) &&
    matchesQuery(lesson, settled.lesson)) : []
  const histories = useQueries({
    queries: scoped.map(lesson => ({
      queryKey: recallKeys.history(lesson.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/history', {
        params: { path: { lesson_id: lesson.id } },
        signal,
      })),
    })),
  })
  const words = normalizeText(settled.question).split(/\s+/).filter(Boolean)
  const results: ReviewResult[] = []
  histories.forEach(({ data }, index) => {
    if (!data) return
    const lesson = scoped[index]
    const answersByQuestion = new Map<string, RecallAnswerRecord[]>()
    for (const answer of data.answers) {
      // Lo storico contiene anche righe con solo il voto.
      if (!answer.answer_text?.trim() && !answer.followup_answer?.trim() && !answer.rounds?.length) continue
      const answers = answersByQuestion.get(answer.question_id)
      if (answers) answers.push(answer)
      else answersByQuestion.set(answer.question_id, [answer])
    }
    const seenIds = new Set<string>()
    for (const question of data.questions) {
      if (question.status === 'discarded' || seenIds.has(question.id)) continue
      seenIds.add(question.id)
      const answers = answersByQuestion.get(question.id) ?? []
      const due = dueIds.has(reviewQuestionKey(lesson.id, question.id))
      const seen = question.status !== 'pending' || answers.length > 0 || due || Boolean(question.outcome)
      const outcome = questionOutcome(question, answers[0])
      if (settled.visibility === 'seen' && !seen || settled.visibility === 'unseen' && seen) continue
      if (settled.schedule === 'due' && !due || settled.outcome !== 'all' && settled.outcome !== outcome) continue
      if (words.length) {
        const text = normalizeText([
          question.question_text,
          ...(question.options ?? []),
          ...answers.flatMap(answer => [
            answer.answer_text, answer.followup_answer, ...(answer.rounds ?? []).map(round => round.answer_text),
          ]),
        ].join('\n'))
        if (!words.every(word => text.includes(word))) continue
      }
      results.push({ lesson, question, due, seen, outcome })
    }
  })
  return {
    results: results.sort((a, b) => Number(b.due) - Number(a.due)),
    pending: enabled && (settled !== filters || histories.some(history => history.isPending)),
    error: histories.find(history => history.isError)?.error,
    retry: () => histories.filter(history => history.isError).forEach(history => void history.refetch()),
  }
}
