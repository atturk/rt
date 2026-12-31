import { useRecallRules } from '@/api/recallRules'
import { isMacKeyboard } from '@/components/lesson/markdownShortcuts'
import { cleanComment, questionTypeId, typeLabel } from '@/lib/recall'
import { EmptyGeneration } from './EmptyGeneration'
import {
  BookOpen,
  Brain,
  Clock,
  MessageSquare,
  SkipForward,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react'
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { ApiError, errorMessage, type Schemas } from '@/api/client'
import { useStartDailyReview } from '@/api/dailyReview'
import { useIssues, useLesson } from '@/api/hooks'
import type { Job } from '@/api/jobStatus'
import {
  BASE_RECALL_TYPES,
  useRecallTypes,
  useAnswer,
  useAnswerSeen,
  useEndSession,
  useNextQuestion,
  usePointsOpened,
  usePrefetchRecallStatic,
  useQuestionStatus,
  useRecallHistory,
  useRecallOverview,
  useRecallQuestions,
  useRegenerateQuestion,
  useRestorable,
  useRestoreQuestions,
  useSkip,
  useSubjectEnd,
  useSubjectNext,
  useSubjectRecall,
  useVote,
  type RecallQuestion,
  type RecallRoundRecord,
  type RecallType,
} from '@/api/recall'
import { AnswerComposer } from './AnswerComposer'
import { PointsBox } from './PointsBox'
import { VastaFinalCard, VastaIntermediateThread, type VastaFinalState } from './VastaColloquium'
import { JobProgress } from '@/components/JobProgress'
import { MathText } from '@/components/MathText'
import { PageHeader } from '@/components/shell/PageHeader'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonTitle } from '@/lib/format'
import { useRecallReviewPreference } from '@/lib/recallReviewPreference'
import { selectionSubject } from '@/lib/recallView'
import { cn } from '@/lib/utils'

const RecallReview = lazy(() => import('./RecallReview'))

type SessionType = RecallType | 'mista'

type EvaluationRecovery =
  | { step: 'history'; result: Job['result']; error?: string }
  | { step: 'seen'; error?: string }

type DiscardReason = NonNullable<Schemas['RecallVote']['reasons']>[number]

const DISCARD_REASONS: { id: DiscardReason; label: string }[] = [
  { id: 'sbagliata', label: 'Sbagliata' },
  { id: 'ambigua', label: 'Ambigua' },
  { id: 'troppi_indizi', label: 'Troppi indizi' },
  { id: 'troppo_facile', label: 'Troppo facile' },
  { id: 'fuori_tema', label: 'Fuori tema' },
  { id: 'gia_vista', label: 'Già vista' },
]

const LAST_TYPE_KEY = 'rt-recall-last-type'

export function RecallSessionHeader({ strip, ...props }: Pick<ComponentProps<typeof PageHeader>, 'title' | 'back' | 'actions'> & { strip?: ReactNode }) {
  const header = <PageHeader {...props} muted className="max-md:[&>h1]:line-clamp-2 max-md:[&>h1]:whitespace-normal max-md:[&>h1]:wrap-anywhere" />
  return strip ? <div className="sticky top-0 z-20">{header}{strip}</div> : header
}

export function RecallSessionContent({ children }: { children: ReactNode }) {
  return (
    <section className="flex flex-1 justify-center px-4 py-8">
      <div className="flex w-full max-w-(--reading-width) flex-col gap-5">{children}</div>
    </section>
  )
}

export function LightweightSession({
  lessonId: propLessonId,
  selectionIds: propSelectionIds,
  materia: propMateria,
  dailyQuestionId,
  dailyQueue,
  unit,
}: {
  lessonId?: number
  selectionIds?: number[]
  materia?: string
  dailyQuestionId?: string
  dailyQueue?: {
    lessonTitle: string
    position: number
    hasMore: boolean
    postponing: boolean
    practiceQuestion?: Pick<RecallQuestion, 'id' | 'status'>
    onAdvance: () => void
    onPostpone?: () => void
    onEvaluationLock: (locked: boolean) => void
    onAnswerComplete: (complete: boolean) => void
  }
  /** Ripasso di una sola unità (dallo Studio): domande filtrate e ritorno alla lettura. */
  unit?: {
    id: string
    title: string
    headerAction?: ReactNode
    headerStrip?: ReactNode
    /** Domande da porre per tipo: i tipi vuoti restano spenti. */
    suggestions?: boolean
    suggestedQtype?: RecallType | null
    pending: Record<string, number>
    onBack: () => void
    /** Finite le domande dell'unità: avanti nello Studio (unità o lezione successiva). */
    onDone?: () => void
    /** Etichetta del pulsante di `onDone` ("Unità successiva", "Fine"…). */
    doneLabel?: string
  }
}) {
  const params = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const dailyReview = Boolean(dailyQuestionId || dailyQueue)
  const practiceQuestion = dailyQueue?.practiceQuestion
  const dailyUrl = `/recall/oggi${location.search}`
  const [reviewEnabled] = useRecallReviewPreference()
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewError, setReviewError] = useState<unknown>(null)
  const [reviewedQuestions, setReviewedQuestions] = useState<ReadonlyMap<number, ReadonlySet<string>>>(() => new Map())
  const sessionRoot = useRef<HTMLDivElement>(null)
  const reviewTrigger = useRef<HTMLElement | null>(null)
  const openReview = useCallback(() => {
    reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setReviewError(null)
    setReviewOpen(true)
  }, [])

  const selectedQuestionIds = useMemo(() => {
    const raw = searchParams.get('domande')
    if (raw) {
      const parsed = raw.split(',').map((s) => s.trim()).filter(Boolean)
      return parsed.length > 0 ? parsed : undefined
    }
    const stateIds = (location.state as { questionIds?: string[] } | null)?.questionIds
    return stateIds && stateIds.length > 0 ? stateIds : undefined
  }, [searchParams, location.state])

  const lessonId = propLessonId ?? (params.lessonId ? Number(params.lessonId) : undefined)
  const isSelection = Boolean(propSelectionIds?.length || params.ids)
  const mac = typeof navigator !== 'undefined' && isMacKeyboard()
  const submitShortcut = mac ? '⌘ Invio' : 'Ctrl Invio'
  const selectionIds = useMemo(() => {
    if (propSelectionIds?.length) return propSelectionIds
    if (params.ids) return params.ids.split(',').map(Number).filter(Boolean)
    return []
  }, [propSelectionIds, params.ids])

  // Dati lezione o selezione
  const lessonQuery = useLesson(lessonId ?? 0)
  const subjectKey = isSelection ? selectionSubject(selectionIds.join(',')) : (propMateria || lessonQuery.data?.materia || '')
  const types = useRecallTypes(lessonId, subjectKey || undefined).data ?? BASE_RECALL_TYPES
  const sessionTypes = [{ id: 'mista', label: 'Mista' }, ...types.filter(t => !unit || t.id !== 'vasta').map(t => ({ id: t.id, label: t.nome }))]

  const overviewQuery = useRecallOverview(unit || dailyReview ? 0 : (lessonId ?? 0))
  const subjectRecallQuery = useSubjectRecall(unit || dailyReview ? '' : subjectKey)

  // Lezione della domanda corrente: nella selezione arriva insieme alla domanda
  const [questionLessonId, setQuestionLessonId] = useState<number | null>(null)
  const activeLessonId = questionLessonId ?? lessonId ?? 0
  const recordReviewed = useCallback((questionId: string) => {
    if (!activeLessonId) return
    setReviewedQuestions(previous => {
      const ids = previous.get(activeLessonId)
      if (ids?.has(questionId)) return previous
      return new Map(previous).set(activeLessonId, new Set(ids).add(questionId))
    })
  }, [activeLessonId])
  // Valutazione delle risposte aperte: job in corso, poi esito letto dallo storico
  const [evaluationJob, setEvaluationJob] = useState<string | null>(null)
  const [evaluationRecovery, setEvaluationRecovery] = useState<EvaluationRecovery | null>(null)
  // Valutazione fallita (es. registrazione senza parlato): resta visibile l'errore e si può rispondere di nuovo
  const [failedEvaluationJob, setFailedEvaluationJob] = useState<string | null>(null)
  // Rigenerazione della domanda: job in corso
  const [regenerationJob, setRegenerationJob] = useState<string | null>(null)
  const history = useRecallHistory(activeLessonId, false)

  // Hooks mutazioni
  const nextLesson = useNextQuestion(lessonId ?? 0)
  const reopenQuestion = useQuestionStatus(lessonId ?? 0).mutateAsync
  const reopened = useRef(false)
  const nextSubject = useSubjectNext(subjectKey)
  const startDaily = useStartDailyReview(lessonId ?? 0).mutateAsync
  const prefetchStatic = usePrefetchRecallStatic()
  const answerSeen = useAnswerSeen(activeLessonId, dailyReview)
  const markSeen = answerSeen.mutateAsync
  const pointsOpenedMutation = usePointsOpened(activeLessonId)
  const answerMutation = useAnswer(activeLessonId, dailyReview)
  const voteMutation = useVote(activeLessonId)
  // Ripasso mirato: domande scelte a cui si è già risposto (per il conteggio «da porre»).
  const [answeredTargeted, setAnsweredTargeted] = useState<ReadonlySet<string>>(() => new Set())
  const answerMutate = answerMutation.mutateAsync
  const submitAnswer = useCallback(async (vars: Parameters<typeof answerMutate>[0]) => {
    const result = await answerMutate(vars)
    const key = isSelection ? `${activeLessonId}:${vars.questionId}` : vars.questionId
    if (selectedQuestionIds?.includes(key)) {
      setAnsweredTargeted((prev) => (prev.has(key) ? prev : new Set(prev).add(key)))
    }
    return result
  }, [answerMutate, activeLessonId, isSelection, selectedQuestionIds])
  const votesEnabled = useRecallRules().data?.votes_enabled ?? true
  const regenerateMutation = useRegenerateQuestion(activeLessonId)
  const skipMutation = useSkip(activeLessonId)
  const endLessonSession = useEndSession(lessonId ?? 0)
  const endSubjectSession = useSubjectEnd(subjectKey)
  const restorable = useRestorable(lessonId ?? 0, Boolean(lessonId && !isSelection && !unit && !dailyReview))
  const restore = useRestoreQuestions(lessonId ?? 0)
  const askedCount = restorable.data?.asked ?? 0
  const wrongCount = restorable.data?.wrong ?? 0

  const issuesQuery = useIssues(lessonId ?? 0, Boolean(lessonId && !isSelection && !unit && !dailyReview))
  const pendingUnitIds = useMemo(() => new Set(
    (issuesQuery.data?.items ?? [])
      // Come il server e il pannello Domande: le segnalazioni ASR non bloccano le domande.
      .filter(item => (!item.decision || item.needs_reconfirmation) && !String((item.issue as { type?: string })?.type ?? '').startsWith('ERR_ASR'))
      .map(item => String((item.issue as { unit_id?: string })?.unit_id || ''))
      .filter(Boolean)
  ), [issuesQuery.data])
  const recallQuestionsQuery = useRecallQuestions(
    lessonId ?? 0,
    Boolean(lessonId && !isSelection),
    Boolean(lessonId && !isSelection && !unit && pendingUnitIds.size > 0),
  )

  const questionsInPendingUnits = useMemo(() => {
    if (!lessonId || pendingUnitIds.size === 0) return 0
    const questions = recallQuestionsQuery.data?.questions ?? []
    return questions.filter(
      q => (q.status === 'pending' || q.status === 'asked') && q.unit_ids.some(u => pendingUnitIds.has(u))
    ).length
  }, [lessonId, pendingUnitIds, recallQuestionsQuery.data])

  // Tipo di recall (persiste l'ultimo usato)
  const [qtype, setQtype] = useState<SessionType>(() => {
    // Ripasso di un'unità o di domande scelte: si parte sempre da tutti i tipi, l'ultimo usato altrove non c'entra.
    if (unit || selectedQuestionIds || dailyReview) return 'mista'
    try {
      const saved = localStorage.getItem(LAST_TYPE_KEY)
      if (saved && /^[a-z][a-z0-9-]{0,63}$/.test(saved)) {
        return saved as SessionType
      }
    } catch {
      // Ignora errori di accesso a localStorage
    }
    return 'quiz'
  })

  // Stato domanda corrente e risposta
  const [currentQuestion, setCurrentQuestion] = useState<RecallQuestion | null>(null)
  const [loadingNext, setLoadingNext] = useState<boolean>(false)
  const [questionCount, setQuestionCount] = useState<number>(0)
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null)
  const [writtenAnswer, setWrittenAnswer] = useState<string>('')
  const [emptyPoolError, setEmptyPoolError] = useState<boolean>(false)
  const [generalError, setGeneralError] = useState<unknown>(null)
  const [nextError, setNextError] = useState<string | null>(null)

  // Esito dopo risposta
  const [evaluatedResult, setEvaluatedResult] = useState<{
    correct?: boolean
    outcome?: 'corretta' | 'parziale' | 'sbagliata'
    explanation?: string
    correctIndex?: number
    correttezza?: number | null
    completezza?: number | null
    attinenza?: number | null
    domandaFollowup?: string | null
    followupQuestion?: string | null
    followupAnswer?: string | null
    followupEvaluation?: string | null
    followupCorrettezza?: number | null
    followupCompletezza?: number | null
    followupAttinenza?: number | null
    parteMancante?: string | null
  } | null>(null)

  // Stato multi-giro per domande vaste con punti
  const [vastaRounds, setVastaRounds] = useState<RecallRoundRecord[]>([])
  const [vastaCovered, setVastaCovered] = useState<number[]>([])
  const [vastaFinal, setVastaFinal] = useState<VastaFinalState | null>(null)
  const pointsOpenedSentRef = useRef<Set<string>>(new Set())

  // Risposta di approfondimento
  const [followupAnswer, setFollowupAnswer] = useState<string>('')

  // Voto
  const [currentVote, setCurrentVote] = useState<'up' | 'down' | null>(null)

  // Modali feedback
  const [discardModalOpen, setDiscardModalOpen] = useState<boolean>(false)
  const [selectedReasons, setSelectedReasons] = useState<Set<DiscardReason>>(() => new Set())
  const [commentModalOpen, setCommentModalOpen] = useState<boolean>(false)
  const [commentText, setCommentText] = useState<string>('')

  // Richiesta prossima domanda: vale solo la risposta dell'ultima richiesta (es. tipo cambiato al volo)
  const requestSeq = useRef(0)
  const showEvaluation = useCallback((saved: Schemas['RecallAnswerRecord'] | Schemas['RecallSavedEvaluation'], hasPointsVasta: boolean) => {
    if (hasPointsVasta) {
      setVastaRounds(saved.rounds ?? [])
      setVastaCovered(saved.points_covered ?? [])
      setWrittenAnswer('')
      if (!saved.evaluation) return
      setVastaFinal({
        grade: saved.grade ?? 0,
        outcome: saved.outcome ?? undefined,
        commento: saved.evaluation,
        correttezza: saved.correttezza,
        completezza: saved.completezza,
        attinenza: saved.attinenza,
      })
    } else {
      setWrittenAnswer(saved.answer_text)
      setFollowupAnswer('')
    }
    setEvaluatedResult({
      outcome: saved.outcome ?? undefined,
      explanation: saved.evaluation ?? undefined,
      correttezza: saved.correttezza,
      completezza: saved.completezza,
      attinenza: saved.attinenza,
      domandaFollowup: saved.domanda_followup,
      followupQuestion: saved.followup_question,
      followupAnswer: saved.followup_answer,
      followupEvaluation: saved.followup_evaluation,
      followupCorrettezza: saved.followup_correttezza,
      followupCompletezza: saved.followup_completezza,
      followupAttinenza: saved.followup_attinenza,
      parteMancante: saved.parte_mancante,
    })
  }, [])

  const confirmEvaluation = useCallback(async (questionId: string, seq: number) => {
    setEvaluationRecovery({ step: 'seen' })
    try {
      await markSeen(questionId)
      if (seq === requestSeq.current) setEvaluationRecovery(null)
    } catch (error) {
      if (seq === requestSeq.current) {
        setEvaluationRecovery({ step: 'seen', error: `Impossibile confermare la lettura. ${errorMessage(error)}` })
      }
    }
  }, [markSeen])

  // Rientrando, la valutazione già salvata si mostra anche se la conferma richiede un altro tentativo.
  useEffect(() => {
    if (!currentQuestion || currentQuestion.evaluation_job_id) return
    const saved = currentQuestion.saved_evaluation
    if (!saved?.evaluation) return
    const seq = requestSeq.current
    const hasPointsVasta = currentQuestion.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
    void Promise.resolve().then(() => {
      if (seq !== requestSeq.current) return
      showEvaluation(saved, hasPointsVasta)
      recordReviewed(currentQuestion.id)
      void confirmEvaluation(currentQuestion.id, seq)
    })
  }, [currentQuestion, confirmEvaluation, recordReviewed, showEvaluation])

  const askNext = useCallback(
    async (typeToAsk: SessionType = qtype, excludeId?: string, reviewOnEmpty = false) => {
      const seq = ++requestSeq.current
      setLoadingNext(true)
      setEmptyPoolError(false)
      setGeneralError(null)
      setNextError(null)
      setSelectedChoice(null)
      setWrittenAnswer('')
      setFollowupAnswer('')
      setEvaluatedResult(null)
      setVastaRounds([])
      setVastaCovered([])
      setVastaFinal(null)
      setEvaluationJob(null)
      setEvaluationRecovery(null)
      setFailedEvaluationJob(null)
      setRegenerationJob(null)
      setCurrentVote(null)
      setDiscardModalOpen(false)
      setSelectedReasons(new Set())
      setCommentModalOpen(false)
      setCommentText('')

      try {
        let q: RecallQuestion
        if (dailyQuestionId) {
          q = await startDaily(dailyQuestionId)
          if (seq !== requestSeq.current) return
        } else if (isSelection) {
          const res = await nextSubject.mutateAsync({ qtype: typeToAsk, exclude: excludeId, questions: selectedQuestionIds?.join(',') })
          if (seq !== requestSeq.current) return
          q = res.lesson_title && !res.question.lesson_title
            ? { ...res.question, lesson_title: res.lesson_title }
            : res.question
          setQuestionLessonId(res.lesson_id)
        } else if (lessonId) {
          if (practiceQuestion?.status === 'answered' && !reopened.current) {
            await reopenQuestion({ questionId: practiceQuestion.id, status: 'pending' })
            reopened.current = true
            if (seq !== requestSeq.current) return
          }
          const questionIds = practiceQuestion ? [practiceQuestion.id] : selectedQuestionIds
          q = await nextLesson.mutateAsync({
            qtype: typeToAsk,
            excludeId,
            unitId: unit?.id,
            ...(questionIds ? { questionIds } : {}),
          })
          if (seq !== requestSeq.current) return
          setQuestionLessonId(lessonId)
        } else {
          return
        }
        setCurrentQuestion(q)
        if (q.type === 'vasta' && (q.punti?.length ?? 0) > 0 && q.saved_evaluation) {
          if (q.saved_evaluation.points_opened_before_answer) {
            pointsOpenedSentRef.current.add(q.id)
          }
          if (!q.saved_evaluation.evaluation) {
            setVastaRounds(q.saved_evaluation.rounds ?? [])
            setVastaCovered(q.saved_evaluation.points_covered ?? [])
            setVastaFinal(null)
          }
        }
        setEvaluationJob(q.evaluation_job_id ?? null)
        setQuestionCount((c) => c + 1)
      } catch (err: unknown) {
        if (seq !== requestSeq.current) return
        if (!dailyReview && err instanceof ApiError && err.code === 'no_questions') {
          setEmptyPoolError(true)
          setCurrentQuestion(null)
          if (reviewOnEmpty) openReview()
        } else {
          setCurrentQuestion(null)
          setNextError(errorMessage(err))
        }
      } finally {
        if (seq === requestSeq.current) {
          setLoadingNext(false)
        }
      }
    },
    [dailyQuestionId, dailyReview, startDaily, isSelection, lessonId, nextLesson, nextSubject, openReview, practiceQuestion, qtype, reopenQuestion, unit, selectedQuestionIds],
  )

  // Caricamento iniziale
  useEffect(() => {
    let active = true
    if (!currentQuestion && !emptyPoolError && (lessonId || isSelection)) {
      Promise.resolve().then(() => {
        if (active) void askNext(qtype)
      })
    }
    return () => {
      active = false
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- invalida le richieste ancora in corso all'uscita
      requestSeq.current++
    }
  }, [lessonId, isSelection]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cambio tipo
  const handleTypeChange = (nextType: SessionType) => {
    // lo stesso tipo non scarta la domanda che c'è già
    if (nextType === qtype && currentQuestion) return
    setQtype(nextType)
    if (!unit && !selectedQuestionIds) {
      try {
        localStorage.setItem(LAST_TYPE_KEY, nextType)
      } catch {
        // Ignora errori localStorage
      }
    }
    void askNext(nextType)
  }

  const handleRestore = (scope: 'asked' | 'wrong') => {
    restore.mutate(scope, {
      onSuccess: () => {
        void askNext(qtype)
      },
    })
  }

  // Risposta a quiz: il clic sull'alternativa è già la risposta (come nello Studio).
  // L'esito, la risposta giusta e la spiegazione li dice il server: /recall/next non li manda.
  const handleQuizAnswer = async (choice: number) => {
    if (!currentQuestion || !activeLessonId || isAnswered || busy) return
    setSelectedChoice(choice)
    try {
      const res = await submitAnswer({ questionId: currentQuestion.id, choice })
      const quiz = 'quiz' in res ? (res.quiz as Schemas['QuizResult']) : null
      setEvaluatedResult({
        correct: quiz?.correct ?? false,
        outcome: quiz?.correct ? 'corretta' : 'sbagliata',
        explanation: quiz?.question.explanation ?? undefined,
        correctIndex: quiz?.question.correct_index ?? undefined,
      })
      recordReviewed(currentQuestion.id)
      prefetchStatic(activeLessonId)
    } catch (err) {
      setSelectedChoice(null)
      setGeneralError(err)
    }
  }

  const handlePointsOpened = () => {
    if (!currentQuestion || !activeLessonId) return
    if (pointsOpenedSentRef.current.has(currentQuestion.id)) return
    pointsOpenedSentRef.current.add(currentQuestion.id)
    pointsOpenedMutation.mutate(currentQuestion.id)
  }

  // Risposta aperta scritta
  const handleWrittenAnswer = async () => {
    if (busy || !writtenAnswer.trim() || !currentQuestion || !activeLessonId) return
    const hasPointsVasta = currentQuestion.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
    try {
      const result = await submitAnswer({
        questionId: currentQuestion.id,
        answer: writtenAnswer.trim(),
        ...(hasPointsVasta ? { round: vastaRounds.length + 1 } : {}),
      })
      setFailedEvaluationJob(null)
      if (result.job) setEvaluationJob(result.job.job_id)
    } catch (err) {
      setGeneralError(err)
    }
  }

  const readEvaluation = async (result: Job['result']) => {
    if (!currentQuestion) return
    const seq = requestSeq.current
    const { id, asked_at } = currentQuestion
    const expectedAnswer = typeof result?.answer === 'string' ? result.answer : undefined
    const round = typeof result?.round === 'number' ? result.round : vastaRounds.length + 1
    const isFollowup = result?.is_followup === true
    setEvaluationRecovery({ step: 'history', result })
    try {
      const { data, isError, error } = await history.refetch()
      if (seq !== requestSeq.current) return
      if (isError) throw error
      // I tentativi precedenti restano nello storico anche quando la domanda torna in coda.
      const saved = data?.answers.find((answer) => {
        if (answer.question_id !== id || (asked_at && answer.answered_at < asked_at)) return false
        if (isVastaWithPoints) {
          return answer.rounds?.length === round &&
            (expectedAnswer === undefined || answer.rounds[round - 1]?.answer_text === expectedAnswer)
        }
        const text = isFollowup ? answer.followup_answer : answer.answer_text
        const evaluation = isFollowup ? answer.followup_evaluation : answer.evaluation
        return evaluation != null && (expectedAnswer === undefined || text === expectedAnswer)
      })
      if (!saved) throw new Error('La valutazione aggiornata manca dalla cronologia.')
      showEvaluation(saved, isVastaWithPoints)
      if (isVastaWithPoints && !saved.evaluation) {
        setEvaluationRecovery(null)
      } else {
        recordReviewed(id)
        void confirmEvaluation(id, seq)
        if (activeLessonId) prefetchStatic(activeLessonId)
      }
    } catch (error) {
      if (seq === requestSeq.current) {
        setEvaluationRecovery({ step: 'history', result, error: errorMessage(error) })
      }
    }
  }

  const evaluationFinished = (state: string, job: Job) => {
    setEvaluationJob(null)
    if (state === 'succeeded') void readEvaluation(job?.result)
    else setFailedEvaluationJob(evaluationJob)
  }

  // Risposta di approfondimento scritta
  const handleFollowupAnswer = async () => {
    if (busy || !followupAnswer.trim() || !currentQuestion || !activeLessonId) return
    try {
      const result = await submitAnswer({
        questionId: currentQuestion.id,
        answer: followupAnswer.trim(),
        isFollowup: true,
      })
      setFailedEvaluationJob(null)
      if (result.job) setEvaluationJob(result.job.job_id)
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Non lo so sull'approfondimento
  const handleFollowupDontKnow = async () => {
    if (busy || !currentQuestion || !activeLessonId) return
    try {
      const res = await submitAnswer({
        questionId: currentQuestion.id,
        dontKnow: true,
        isFollowup: true,
      })
      if (res.job) setEvaluationJob(res.job.job_id)
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Salta approfondimento
  const handleSkipFollowup = async () => {
    if (busy || !currentQuestion || !activeLessonId) return
    try {
      const res = await submitAnswer({
        questionId: currentQuestion.id,
        skipFollowup: true,
      })
      const quizRes = (res as { quiz?: { parte_mancante?: string | null } } | undefined)?.quiz
      let parteMancante: string | null | undefined =
        quizRes && 'parte_mancante' in quizRes ? quizRes.parte_mancante : undefined
      if (parteMancante === undefined) {
        const refetched = await history.refetch()
        const saved = refetched?.data?.answers?.find((a) => a.question_id === currentQuestion.id)
        parteMancante = saved?.parte_mancante ?? null
      }
      setEvaluatedResult((prev) => (prev ? { ...prev, domandaFollowup: null, parteMancante } : null))
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Non lo so
  const handleDontKnow = async () => {
    if (busy || !currentQuestion || !activeLessonId) return
    const hasPointsVasta = currentQuestion.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
    try {
      const res = await submitAnswer({
        questionId: currentQuestion.id,
        dontKnow: true,
        ...(hasPointsVasta ? { round: vastaRounds.length + 1 } : {}),
      })
      if (res.job) {
        setEvaluationJob(res.job.job_id)
        return
      }
      const quiz = 'quiz' in res ? (res.quiz as Schemas['QuizResult']) : null
      setEvaluatedResult({
        correct: false,
        outcome: 'sbagliata',
        explanation: quiz?.question.explanation ?? currentQuestion.explanation ?? undefined,
        correctIndex: quiz?.question.correct_index ?? undefined,
      })
      recordReviewed(currentQuestion.id)
      prefetchStatic(activeLessonId)
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Salta domanda
  const handleSkip = async () => {
    if (!currentQuestion || !activeLessonId) return
    try {
      await skipMutation.mutateAsync(currentQuestion.id)
      // la saltata torna in coda: non deve essere subito la prossima
      void askNext(qtype, currentQuestion.id)
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Voto
  const handleVote = (voteType: 'up' | 'down') => {
    if (!currentQuestion || !activeLessonId) return
    if (voteType === 'up') {
      voteMutation.mutate({ questionId: currentQuestion.id, vote: 'up' })
      setCurrentVote('up')
    } else {
      setCurrentVote('down')
      setDiscardModalOpen(true)
    }
  }

  // Conferma scarto con motivi
  const handleConfirmDiscard = () => {
    if (!currentQuestion || !activeLessonId) return
    const reasons = Array.from(selectedReasons)
    voteMutation.mutate({
      questionId: currentQuestion.id,
      vote: 'down',
      reasons,
    })
    setDiscardModalOpen(false)
    void askNext()
  }

  // Commenta e rigenera
  const handleCommentRegenerate = async () => {
    if (!currentQuestion || !activeLessonId || !commentText.trim()) return
    try {
      const res = await regenerateMutation.mutateAsync({
        questionId: currentQuestion.id,
        comment: commentText.trim(),
      })
      setCommentModalOpen(false)
      if (res && typeof res === 'object' && 'job_id' in res && (res as { job_id?: string }).job_id) {
        setRegenerationJob((res as { job_id: string }).job_id)
      } else {
        void askNext()
      }
    } catch (err) {
      setGeneralError(err)
    }
  }

  const regenerationFinished = () => {
    setRegenerationJob(null)
    void askNext()
  }

  // Una domanda lasciata senza risposta resta posta e si riprende al rientro.
  const finishSession = async () => {
    if (dailyReview) {
      navigate(dailyQueue ? '/' : dailyUrl)
      return
    }
    if (unit) {
      if (lessonId) {
        try {
          await endLessonSession.mutateAsync()
        } catch {
          // la sessione dell'unità finisce comunque: si torna allo studio
        }
      }
      unit.onBack()
      return
    }
    if (isSelection) {
      await endSubjectSession.mutateAsync()
      navigate('/')
    } else if (lessonId) {
      await endLessonSession.mutateAsync()
      navigate(`/lezioni/${lessonId}`)
    }
  }

  const handleEnd = () => {
    if (!dailyReview && reviewEnabled) openReview()
    else void finishSession()
  }

  const returnToSession = () => {
    setReviewOpen(false)
    requestAnimationFrame(() => (reviewTrigger.current?.isConnected ? reviewTrigger.current : sessionRoot.current)?.focus())
  }

  const closeFromReview = async () => {
    setReviewError(null)
    try {
      await finishSession()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'no_active_session') navigate(backUrl)
      else setReviewError(error)
    }
  }

  // Titolo della lezione / selezione
  const title = useMemo(() => {
    if (isSelection) {
      return `Selezione (${selectionIds.length} lezioni)`
    }
    if (lessonQuery.data) {
      return lessonTitle(lessonQuery.data)
    }
    return 'Lezione'
  }, [isSelection, selectionIds.length, lessonQuery.data])

  const backUrl = dailyReview ? dailyUrl : isSelection ? '/' : `/lezioni/${lessonId ?? ''}`

  // Calcolo domande da porre
  const daPorreCount = useMemo(() => {
    // Ripassa solo queste: il conteggio è quello delle domande scelte.
    if (selectedQuestionIds) return selectedQuestionIds.filter((id) => !answeredTargeted.has(id)).length
    if (isSelection) {
      const stats = subjectRecallQuery.data?.lessons ?? []
      return stats.reduce((acc, l) => {
        const byType = (l.questions ?? {}) as Record<string, Record<string, number>>
        let lessonPending = 0
        for (const s of Object.values(byType)) {
          lessonPending += (s?.pending ?? 0) + (s?.asked ?? 0)
        }
        return acc + lessonPending
      }, 0)
    }
    const counts = overviewQuery.data?.questions ?? {}
    let total = 0
    for (const qtypeObj of Object.values(counts)) {
      total += ((qtypeObj as Record<string, number>)?.pending ?? 0) + ((qtypeObj as Record<string, number>)?.asked ?? 0)
    }
    return total
  }, [selectedQuestionIds, answeredTargeted, isSelection, subjectRecallQuery.data, overviewQuery.data])

  const unitPending = unit ? Object.values(unit.pending).reduce((a, b) => a + b, 0) : 0
  // Le domande vaste non si attaccano a una singola unità: nel ripasso dell'unità non ci sono.
  const isQuiz = currentQuestion?.type === 'quiz'
  const isVastaWithPoints = currentQuestion?.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
  const isAnswered = evaluatedResult !== null || vastaFinal !== null
  const evaluationLocked = answerMutation.isPending || evaluationJob !== null || evaluationRecovery !== null
  const onDailyEvaluationLock = dailyQueue?.onEvaluationLock
  const onDailyAnswerComplete = dailyQueue?.onAnswerComplete
  const dailyAnswerComplete = isAnswered && !evaluatedResult?.domandaFollowup
  useEffect(() => {
    onDailyEvaluationLock?.(evaluationLocked)
  }, [onDailyEvaluationLock, evaluationLocked])
  useEffect(() => {
    onDailyAnswerComplete?.(dailyAnswerComplete)
  }, [onDailyAnswerComplete, dailyAnswerComplete])
  const hasFollowupEval = Boolean(evaluatedResult?.followupEvaluation)
  const displayCorrettezza = hasFollowupEval
    ? (evaluatedResult?.followupCorrettezza ?? evaluatedResult?.correttezza)
    : evaluatedResult?.correttezza
  const displayCompletezza = hasFollowupEval
    ? (evaluatedResult?.followupCompletezza ?? evaluatedResult?.completezza)
    : evaluatedResult?.completezza
  const displayAttinenza = hasFollowupEval
    ? (evaluatedResult?.followupAttinenza ?? evaluatedResult?.attinenza)
    : evaluatedResult?.attinenza
  const hasDisplayScores = displayCorrettezza != null || displayCompletezza != null || displayAttinenza != null
  const mainComment = evaluatedResult?.followupEvaluation ?? evaluatedResult?.explanation
  const hasInitialScores =
    evaluatedResult?.correttezza != null ||
    evaluatedResult?.completezza != null ||
    evaluatedResult?.attinenza != null
  const sessionBusy =
    loadingNext ||
    answerMutation.isPending ||
    voteMutation.isPending ||
    regenerateMutation.isPending ||
    regenerationJob !== null ||
    nextLesson.isPending ||
    nextSubject.isPending ||
    Boolean(dailyQueue?.postponing)
  const busy = sessionBusy || evaluationLocked

  const optionLetters = ['A', 'B', 'C', 'D']
  const Content = dailyQueue ? Fragment : RecallSessionContent
  const questionLessonTitle = currentQuestion?.lesson_title || dailyQueue?.lessonTitle
  const questionNumber = dailyQueue?.position ?? questionCount

  const session = (
    <div
      hidden={reviewOpen}
      ref={sessionRoot}
      tabIndex={-1}
      className={cn('flex flex-col outline-none', dailyQueue ? 'gap-5' : 'min-h-screen bg-background')}
      data-testid={dailyQueue ? undefined : 'recall-session-page'}
    >
      {!dailyQueue && <RecallSessionHeader
        strip={unit?.headerStrip}
        back={unit ? { onClick: unit.onBack, label: 'Torna allo studio' } : { to: backUrl, label: 'Esci' }}
        title={
          unit ? (
            <>
              Ripasso · <strong className="font-semibold text-foreground">{unit.title}</strong>
            </>
          ) : (
            <>
              {dailyReview ? 'Ripasso di oggi' : 'Ripasso'} · <strong className="font-semibold text-foreground">{title}</strong>
            </>
          )
        }
        actions={
          unit ? (
            <div className="flex items-center gap-1">
              <IconButton label="Torna allo studio" icon={BookOpen} onClick={unit.onBack} />
              {unit.headerAction}
            </div>
          ) : !dailyReview ? (
            <span className="text-meta text-muted-foreground">{daPorreCount} da porre</span>
          ) : undefined
        }
      />}

      <Content>
          {/* Selettore tipi (chips) */}
          {!dailyReview && <div
            role="group"
            aria-label="Tipo di domanda"
            className="flex flex-wrap justify-center gap-1.5"
          >
            {sessionTypes.map(({ id: typeId, label }) => {
              const active = qtype === typeId
              const count = unit ? (typeId === 'mista' ? unitPending : unit.pending[typeId] ?? 0) : null
              return (
                <Chip
                  key={typeId}
                  className="min-h-(--control-size) max-w-full wrap-anywhere"
                  active={active}
                  aria-pressed={active}
                  disabled={count === 0 || evaluationLocked}
                  onClick={() => handleTypeChange(typeId)}
                >
                  {label}{count ? ` ${count}` : ''}
                </Chip>
              )
            })}
          </div>}

          <ActionErrorAlert error={generalError} onDismiss={() => setGeneralError(null)} />

          {nextError && (
            <div className="rounded-lg border border-danger/30 bg-danger-soft p-4" data-testid="recall-next-error">
              <p className="text-body text-danger">{nextError}</p>
              <div className="mt-3 flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void askNext()}>
                  Riprova
                </Button>
                {dailyQueue && (
                  <Button variant="outline" size="sm" onClick={dailyQueue.onAdvance}>Salta</Button>
                )}
                <Button variant="ghost" size="sm" onClick={handleEnd}>
                  Termina
                </Button>
              </div>
            </div>
          )}

          {emptyPoolError && (
            <div className="rounded-lg border bg-card p-6 text-center" data-testid="recall-empty">
              <Brain className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
              <p className="text-body font-semibold">
                {unit
                  ? qtype === 'mista'
                    ? 'Hai finito le domande di questa unità'
                    : 'Nessuna domanda di questo tipo'
                  : selectedQuestionIds
                    ? 'Hai ripassato tutte le sbagliate'
                    : 'Nessuna domanda disponibile'}
              </p>
              <p className="mt-1 text-meta text-muted-foreground">
                {unit
                  ? qtype === 'mista'
                    ? 'Puoi tornare al testo dell’unità o andare avanti.'
                    : 'Scegli un altro tipo o prova mista.'
                  : selectedQuestionIds
                    ? 'Le domande che sbagli di nuovo restano nel pannello dei ripassi.'
                  : isSelection
                    ? (qtype === 'mista' || daPorreCount === 0)
                      ? 'Non ci sono domande da porre. Puoi generare nuove domande dai pannelli delle rispettive lezioni.'
                      : 'Non ci sono domande da porre per il tipo selezionato. Scegli un altro tipo o prova mista.'
                    : (qtype === 'mista' || daPorreCount === 0)
                      ? 'Non ci sono domande da porre in questa lezione. Puoi generarne di nuove o riproporre quelle già poste.'
                      : 'Non ci sono domande da porre per il tipo selezionato. Scegli un altro tipo o prova mista.'}
              </p>
              {questionsInPendingUnits > 0 && lessonId && (
                <p className="mt-2 text-meta text-muted-foreground" data-testid="pending-review-note">
                  {questionsInPendingUnits === 1 ? '1 domanda in attesa della Verifica' : `${questionsInPendingUnits} domande in attesa della Verifica`}
                  {' · '}
                  <Link to={`/lezioni/${lessonId}?panel=verifica`} className="font-semibold text-link hover:underline">
                    Apri Verifica
                  </Link>
                </p>
              )}
              {!isSelection && !selectedQuestionIds && lessonId && <EmptyGeneration lessonId={lessonId} unit={unit} available={qtype === 'mista' || (unit ? unitPending === 0 : daPorreCount === 0)} onGenerated={() => {
                setQtype('mista')
                void askNext('mista')
              }} />}
              {restore.isError && <ActionErrorAlert error={restore.error} onDismiss={restore.reset} className="mt-3" />}
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2 empty:hidden [&_button]:min-h-(--control-size)">
                {/* Prova mista: solo quando serve davvero (tipo diverso da mista e domande da porre > 0) */}
                {qtype !== 'mista' && (unit ? unitPending > 0 : daPorreCount > 0) && (
                  <Button variant="outline" size="sm" onClick={() => handleTypeChange('mista')}>
                    Prova mista
                  </Button>
                )}

                {/* Ripescaggio: solo se una lezione sola o modo unità, e conteggio > 0 */}
                {!isSelection && !selectedQuestionIds && lessonId && wrongCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={restore.isPending}
                    onClick={() => handleRestore('wrong')}
                  >
                    Riproponi le sbagliate ({wrongCount})
                  </Button>
                )}
                {!isSelection && !selectedQuestionIds && lessonId && askedCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={restore.isPending}
                    onClick={() => handleRestore('asked')}
                  >
                    Riproponi le risposte ({askedCount})
                  </Button>
                )}

                {!dailyReview && reviewEnabled && (
                  <Button variant="outline" size="sm" onClick={openReview}>
                    Apri il riepilogo
                  </Button>
                )}
                {/* Modo unità: Torna allo studio e Unità successiva */}
                {unit && (
                  <Button variant="outline" size="sm" onClick={unit.onBack}>
                    Torna allo studio
                  </Button>
                )}
                {unit?.onDone && (
                  <Button size="sm" onClick={unit.onDone} data-testid="recall-unit-done">
                    {unit.doneLabel ?? 'Avanti'}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Caricamento prossima domanda */}
          {loadingNext && (
            <div className="flex flex-col gap-4" data-testid="recall-loading">
              <div
                role="status"
                aria-busy="true"
                aria-label="Caricamento della prossima domanda"
                className="flex flex-col gap-4"
              >
                <div className="flex flex-col gap-1">
                  <div className="rt-skeleton h-4 w-44 rounded-md" />
                  <div className="rt-unit-pending">
                    <div />
                    <div />
                    <div />
                  </div>
                </div>
                {(qtype === 'quiz' || (qtype === 'mista' && isQuiz)) && (
                  <div className="flex flex-col gap-2">
                    <div className="rt-skeleton h-12 w-full rounded-md" />
                    <div className="rt-skeleton h-12 w-full rounded-md" />
                    <div className="rt-skeleton h-12 w-full rounded-md" />
                    <div className="rt-skeleton h-12 w-full rounded-md" />
                  </div>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-end gap-3 border-t pt-3">
                <Button variant="outline" onClick={handleEnd} disabled={busy}>
                  Termina
                </Button>
              </div>
            </div>
          )}

          {/* Domanda corrente */}
          {!loadingNext && currentQuestion && (
            <div className="flex flex-col gap-4" data-testid="recall-question" data-question-id={currentQuestion.id} data-type={questionTypeId(currentQuestion)}>
              <div className="flex flex-col gap-1">
                <p className="flex flex-wrap items-center gap-x-1 text-meta text-muted-foreground" data-testid="recall-question-meta">
                  {questionLessonTitle ? (
                    <>
                      <span>{typeLabel(questionTypeId(currentQuestion), types).toUpperCase()} ·</span>
                      <Tooltip content={questionLessonTitle}>
                        {(trigger) => (
                          <span
                            {...trigger}
                            className="inline-block max-w-[200px] truncate align-bottom"
                            data-testid="question-lesson-title"
                          >
                            {questionLessonTitle}
                          </span>
                        )}
                      </Tooltip>
                      <span>· unità {currentQuestion.unit_ids.join(', ')} · domanda {questionNumber}</span>
                    </>
                  ) : (
                    `${typeLabel(questionTypeId(currentQuestion), types).toUpperCase()} · unità ${currentQuestion.unit_ids.join(', ')} · domanda ${questionNumber}`
                  )}
                </p>
                <h2 className="flex items-start gap-2 text-heading font-semibold leading-relaxed">
                  <span className="min-w-0 flex-1" data-testid="recall-question-text">
                    <MathText text={currentQuestion.question_text} />
                  </span>
                  {currentQuestion.precedente && (
                    <Tooltip content="Precedente all'ultima aggiunta di fonti">
                      {(trigger) => (
                        <span
                          {...trigger}
                          className="mt-1.5 inline-flex shrink-0 items-center text-muted-foreground"
                          data-testid="question-precedente-icon"
                        >
                          <Clock className="size-4" aria-hidden />
                        </span>
                      )}
                    </Tooltip>
                  )}
                </h2>
              </div>

              {isVastaWithPoints && vastaRounds.length === 0 && !vastaFinal && !evaluationLocked && (
                <PointsBox points={currentQuestion.punti!} onFirstOpen={handlePointsOpened} />
              )}

              {/* Area risposte Quiz */}
              {isQuiz && currentQuestion.options && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-col gap-2">
                    {currentQuestion.options.map((option, idx) => {
                      const letter = optionLetters[idx] || String(idx + 1)
                      const isSelected = selectedChoice === idx
                      const isCorrect = evaluatedResult?.correctIndex === idx
                      const isWrongSelection = isAnswered && isSelected && !isCorrect

                      return (
                        <Button
                          key={idx}
                          variant={isSelected ? 'default' : 'outline'}
                          disabled={isAnswered || busy}
                          onClick={() => void handleQuizAnswer(idx)}
                          className={cn(
                            'h-auto min-h-12 w-full justify-start whitespace-normal rounded-lg px-3.5 py-2.5 text-left text-body font-normal transition-colors',
                            isAnswered && isCorrect && 'border-success bg-success-soft text-success font-semibold',
                            isAnswered && isWrongSelection && 'border-danger bg-danger-soft text-danger font-medium',
                          )}
                        >
                          <span className="mr-2 font-semibold opacity-75">{letter}.</span>
                          <MathText text={option} className="flex-1" />
                        </Button>
                      )
                    })}
                  </div>

                  {!isAnswered && (
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={handleDontKnow}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        Non lo so
                      </Button>
                      <span className="text-meta text-muted-foreground">Tocca l’alternativa per rispondere</span>
                    </div>
                  )}
                </div>
              )}

              {/* Risposte aperte (tipi base e personalizzati) */}
              {!isQuiz && (
                <div className="flex flex-col gap-3">
                  {isVastaWithPoints && vastaRounds.length > 0 && !vastaFinal && (
                    <VastaIntermediateThread
                      points={currentQuestion.punti!}
                      rounds={vastaRounds}
                      covered={vastaCovered}
                      busy={busy}
                      evaluating={evaluationJob !== null}
                      writtenAnswer={writtenAnswer}
                      onWrittenAnswerChange={setWrittenAnswer}
                      onSubmitWritten={() => void handleWrittenAnswer()}
                      onDontKnow={() => void handleDontKnow()}
                      submitShortcut={submitShortcut}
                      lessonId={activeLessonId}
                      resetKey={`${currentQuestion.id}:vasta:${vastaRounds.length}`}
                    />
                  )}
                  {!isAnswered && !evaluationJob && !(isVastaWithPoints && vastaRounds.length > 0) && (
                    <AnswerComposer
                      value={writtenAnswer}
                      onChange={setWrittenAnswer}
                      onSubmit={() => void handleWrittenAnswer()}
                      onDontKnow={() => void handleDontKnow()}
                      busy={busy}
                      placeholder="Scrivi qui la tua risposta…"
                      ariaLabel="Risposta scritta"
                      rows={4}
                      submitShortcut={submitShortcut}
                      lessonId={activeLessonId}
                      resetKey={`${currentQuestion.id}:main:${vastaRounds.length}`}
                    />
                  )}
                </div>
              )}

              {evaluationJob && (
                <JobProgress jobId={evaluationJob} label="Valutazione della risposta" onFinished={evaluationFinished} />
              )}
              {evaluationRecovery?.error ? (
                <ActionErrorAlert
                  error={evaluationRecovery.error}
                  action={(
                    <Button type="button" variant="outline" size="sm" onClick={() => {
                      if (evaluationRecovery.step === 'history') void readEvaluation(evaluationRecovery.result)
                      else void confirmEvaluation(currentQuestion.id, requestSeq.current)
                    }}>
                      Ricarica la valutazione
                    </Button>
                  )}
                />
              ) : evaluationRecovery && (
                <p className="text-meta text-muted-foreground" role="status">
                  {evaluationRecovery.step === 'history' ? 'Carico la valutazione…' : 'Confermo la lettura…'}
                </p>
              )}
              {failedEvaluationJob && !evaluationJob && (
                <JobProgress jobId={failedEvaluationJob} label="Valutazione della risposta" />
              )}
              {regenerationJob && (
                <JobProgress jobId={regenerationJob} label="Rigenerazione della domanda" onFinished={regenerationFinished} />
              )}

              {/* Scheda Esito */}
              {isAnswered && isVastaWithPoints && vastaFinal && (
                <VastaFinalCard
                  points={currentQuestion.punti!}
                  rounds={vastaRounds}
                  covered={vastaCovered}
                  finalState={vastaFinal}
                  unitIds={currentQuestion.unit_ids}
                  activeLessonId={activeLessonId}
                />
              )}
              {isAnswered && !isVastaWithPoints && evaluatedResult && (
                <div
                  className={cn(
                    'rounded-lg border p-3.5 text-body',
                    evaluatedResult.outcome === 'corretta'
                      ? 'border-success/40 bg-success-soft'
                      : evaluatedResult.outcome === 'parziale'
                        ? 'border-warning/40 bg-warning-soft'
                        : evaluatedResult.outcome === 'sbagliata'
                          ? 'border-danger/30 bg-danger-soft'
                          : 'bg-card',
                  )}
                  data-testid="recall-result-card"
                >
                  <p
                    className={cn(
                      'font-semibold',
                      evaluatedResult.outcome === 'corretta'
                        ? 'text-success'
                        : evaluatedResult.outcome === 'parziale'
                          ? 'text-warning'
                          : evaluatedResult.outcome === 'sbagliata'
                            ? 'text-danger'
                            : 'text-foreground',
                    )}
                  >
                    {evaluatedResult.outcome === 'corretta'
                      ? 'Giusto.'
                      : evaluatedResult.outcome === 'parziale'
                        ? 'Risposta parziale.'
                        : evaluatedResult.outcome === 'sbagliata'
                          ? 'Sbagliata.'
                          : 'Valutazione'}
                  </p>

                  {hasDisplayScores && (
                    <div className="mt-2 flex flex-wrap gap-2" data-testid="recall-eval-scores">
                      {displayCorrettezza != null && (
                        <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                          Correttezza {displayCorrettezza}%
                        </span>
                      )}
                      {displayCompletezza != null && (
                        <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                          Completezza {displayCompletezza}%
                        </span>
                      )}
                      {displayAttinenza != null && (
                        <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                          Attinenza {displayAttinenza}%
                        </span>
                      )}
                    </div>
                  )}

                  {mainComment && (
                    <p className="mt-1 text-meta leading-relaxed">
                      <MathText text={cleanComment(mainComment, hasDisplayScores)} />
                    </p>
                  )}
                  {!evaluatedResult.domandaFollowup && !evaluatedResult.followupEvaluation && evaluatedResult.parteMancante && (
                    <div className="mt-3 rounded-lg border border-border/60 bg-muted/30 p-2.5 text-meta" data-testid="recall-missing-part">
                      <p className="text-xs font-semibold text-muted-foreground">Cosa mancava</p>
                      <p className="mt-0.5 leading-relaxed"><MathText text={evaluatedResult.parteMancante} /></p>
                    </div>
                  )}
                  {currentQuestion.unit_ids.length > 0 && activeLessonId > 0 && (
                    <p className="mt-2 text-meta">
                      <Link
                        to={`/studio/lezione/${activeLessonId}?unita=${encodeURIComponent(currentQuestion.unit_ids[0])}`}
                        className="font-medium text-link underline underline-offset-2 hover:opacity-80"
                      >
                        Rileggi l'unità {currentQuestion.unit_ids.join(', ')}
                      </Link>
                    </p>
                  )}

                  {/* Recap Approfondimento se completato */}
                  {(evaluatedResult.followupQuestion || evaluatedResult.followupEvaluation) && (
                    <div className="mt-3 rounded-lg border border-border/50 bg-muted/20 p-2.5 text-xs text-muted-foreground" data-testid="recall-followup-recap">
                      {evaluatedResult.followupQuestion && (
                        <>
                          <p className="font-semibold">Domanda di approfondimento:</p>
                          <p className="mt-0.5"><MathText text={evaluatedResult.followupQuestion} /></p>
                        </>
                      )}
                      {evaluatedResult.followupAnswer && (
                        <>
                          <p className="mt-2 font-semibold">La tua risposta:</p>
                          <p className="mt-0.5 italic"><MathText text={evaluatedResult.followupAnswer} /></p>
                        </>
                      )}
                      {evaluatedResult.followupEvaluation && (hasInitialScores || evaluatedResult.explanation) && (
                        <div className="mt-2 border-t border-border/40 pt-2 text-[11px] opacity-85">
                          {hasInitialScores && (
                            <p>
                              Prima valutazione:{' '}
                              {[
                                evaluatedResult.correttezza != null ? `Correttezza ${evaluatedResult.correttezza}%` : null,
                                evaluatedResult.completezza != null ? `Completezza ${evaluatedResult.completezza}%` : null,
                                evaluatedResult.attinenza != null ? `Attinenza ${evaluatedResult.attinenza}%` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                          {evaluatedResult.explanation && (
                            <p className="mt-1">
                              <MathText text={cleanComment(evaluatedResult.explanation, hasInitialScores)} />
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Box di Approfondimento (in attesa di risposta 2) */}
                  {evaluatedResult.domandaFollowup && (
                    <div className="mt-3 rounded-lg border border-primary/30 bg-primary/5 p-3" data-testid="recall-followup-box">
                      <p className="font-semibold text-xs text-foreground">Domanda di approfondimento:</p>
                      <p className="mt-1 text-sm text-foreground"><MathText text={evaluatedResult.domandaFollowup} /></p>
                      <div className="mt-2.5">
                        <AnswerComposer
                          value={followupAnswer}
                          onChange={setFollowupAnswer}
                          onSubmit={() => void handleFollowupAnswer()}
                          onDontKnow={() => void handleFollowupDontKnow()}
                          busy={busy}
                          placeholder="Scrivi qui la tua risposta di approfondimento..."
                          ariaLabel="Risposta di approfondimento"
                          rows={3}
                          submitShortcut={submitShortcut}
                          lessonId={activeLessonId}
                          resetKey={`${currentQuestion.id}:followup`}
                          textareaTestId="recall-followup-input"
                          textareaClassName="bg-background p-2 text-sm"
                          submitTestId="recall-followup-submit"
                          submitSize="sm"
                          extraLeft={
                            <IconButton
                              label="Salta l'approfondimento"
                              icon={SkipForward}
                              side="top"
                              disabled={busy}
                              onClick={handleSkipFollowup}
                              data-testid="recall-followup-skip"
                            />
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Barra azioni inferiori */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                {dailyQueue?.onPostpone && !isAnswered && vastaRounds.length === 0 && (
                  <Button variant="ghost" onClick={dailyQueue.onPostpone} disabled={busy}>
                    Rimanda a domani
                  </Button>
                )}
                {!dailyReview && <div className="flex items-center gap-1.5">
                  {votesEnabled && <>
                  <IconButton
                    label="Buona domanda"
                    icon={ThumbsUp}
                    active={currentVote === 'up'}
                    disabled={evaluationLocked}
                    onClick={() => handleVote('up')}
                  />
                  <IconButton
                    label="Domanda da scartare"
                    icon={ThumbsDown}
                    active={currentVote === 'down'}
                    disabled={evaluationLocked}
                    onClick={() => handleVote('down')}
                  />
                  </>}
                  <IconButton
                    label="Commenta la domanda"
                    icon={MessageSquare}
                    disabled={evaluationLocked}
                    onClick={() => setCommentModalOpen(true)}
                  />
                  {/* Prima di rispondere si salta (la domanda torna fra quelle da porre); "Prossima"
                      compare dopo la risposta, quando non lascia niente a metà. */}
                  {!isAnswered && !evaluationLocked && vastaRounds.length === 0 && (
                    <IconButton
                      label="Salta la domanda"
                      icon={SkipForward}
                      disabled={busy}
                      onClick={handleSkip}
                    />
                  )}
                </div>}

                <div className="ml-auto flex items-center gap-2">
                  <Button variant="outline" onClick={handleEnd} disabled={sessionBusy}>
                    {dailyReview && !dailyQueue ? 'Torna al ripasso di oggi' : 'Termina'}
                  </Button>
                  {dailyQueue && dailyAnswerComplete && (
                    <Button disabled={busy} onClick={dailyQueue.onAdvance}>
                      {dailyQueue.hasMore ? 'Prossima' : 'Fine'}
                    </Button>
                  )}
                  {!dailyReview && evaluatedResult && !evaluatedResult.domandaFollowup && (
                    <Button
                      variant="default"
                      disabled={busy}
                      onClick={() => {
                        if (!isSelection && currentQuestion.remaining === 0) {
                          if (reviewEnabled) openReview()
                          else {
                            setCurrentQuestion(null)
                            setEmptyPoolError(true)
                          }
                        } else void askNext(qtype, undefined, reviewEnabled)
                      }}
                    >
                      {!isSelection && currentQuestion.remaining === 0 ? 'Fine' : 'Prossima'}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
      </Content>

      {/* Modal Domanda Scartata (Telefono-Pollice-Giu.dc.html) */}
      <Modal
        open={discardModalOpen}
        onClose={() => setDiscardModalOpen(false)}
        title="Domanda scartata"
      >
        <div className="mt-3 flex flex-col gap-3.5">
          <p className="text-meta text-muted-foreground">
            Non te la riproporrò. Perché? <span className="opacity-75">(facoltativo)</span>
          </p>

          <div role="group" aria-label="Motivo dello scarto" className="flex flex-wrap gap-2">
            {DISCARD_REASONS.map(({ id: reasonId, label: reasonLabel }) => {
              const checked = selectedReasons.has(reasonId)
              return (
                <Chip
                  key={reasonId}
                  active={checked}
                  aria-pressed={checked}
                  onClick={() => {
                    const next = new Set(selectedReasons)
                    if (checked) next.delete(reasonId)
                    else next.add(reasonId)
                    setSelectedReasons(next)
                  }}
                >
                  {reasonLabel}
                </Chip>
              )
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setDiscardModalOpen(false)
              setCommentModalOpen(true)
            }}
            className="inline-flex items-center gap-1.5 self-start text-meta text-link hover:underline"
          >
            <MessageSquare className="size-3.5" aria-hidden />
            Scrivi un commento e rigenera
          </button>

          <div className="mt-2 flex items-center justify-between gap-2 border-t pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDiscardModalOpen(false)}
            >
              Annulla
            </Button>
            <Button variant="default" size="sm" onClick={handleConfirmDiscard}>
              Prossima
            </Button>
          </div>
        </div>
      </Modal>

      {/* Modal Commenta e Rigenera (Telefono-Commenta.dc.html) */}
      <Modal
        open={commentModalOpen && Boolean(currentQuestion)}
        onClose={() => setCommentModalOpen(false)}
        title="Commenta la domanda"
      >
        {currentQuestion && (
          <div className="mt-3 flex flex-col gap-3.5">
            <div className="rounded-lg bg-muted/50 p-2.5 text-meta">
              <p className="text-muted-foreground">
                {typeLabel(questionTypeId(currentQuestion), types).toUpperCase()} · unità {currentQuestion.unit_ids.join(', ')}
              </p>
              <p className="mt-0.5 font-medium text-foreground flex items-center gap-1.5">
                <MathText text={currentQuestion.question_text} />
                {currentQuestion.precedente && (
                  <Tooltip content="Precedente all'ultima aggiunta di fonti">
                    {(trigger) => (
                      <span
                        {...trigger}
                        className="inline-flex shrink-0 items-center text-muted-foreground"
                        data-testid="question-precedente-icon"
                      >
                        <Clock className="size-3.5" aria-hidden />
                      </span>
                    )}
                  </Tooltip>
                )}
              </p>
            </div>

            <div>
              <label
                htmlFor="comment-textarea"
                className="mb-1 block text-meta text-muted-foreground"
              >
                Cosa non va, o cosa vorresti invece
              </label>
              <textarea
                id="comment-textarea"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    e.stopPropagation()
                    if (commentText.trim() && !regenerateMutation.isPending) {
                      handleCommentRegenerate()
                    }
                  }
                }}
                placeholder="Per esempio: troppo facile, chiedimi di ragionare su un esempio concreto."
                rows={4}
                className="block w-full resize-none rounded-md border bg-card p-2.5 text-meta placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            </div>

            <Button
              variant="default"
              size="sm"
              disabled={!commentText.trim() || regenerateMutation.isPending}
              onClick={handleCommentRegenerate}
              title={submitShortcut}
              className="mt-1 self-start"
            >
              <Sparkles className="mr-1.5 size-3.5" aria-hidden />
              {regenerateMutation.isPending ? 'Invio in corso…' : 'Invia e rigenera'}
            </Button>
          </div>
        )}
      </Modal>
    </div>
  )

  return (
    <>
      {reviewOpen && (
        <Suspense fallback={<p role="status" className="p-4 text-body text-muted-foreground">Carico il riepilogo…</p>}>
          <RecallReview
            lessonIds={lessonId ? [lessonId] : selectionIds}
            unitId={unit?.id}
            questionIds={reviewedQuestions}
            onBack={returnToSession}
            onFinish={closeFromReview}
            onAdvance={unit?.onDone}
            advanceLabel={unit?.doneLabel}
            closing={endLessonSession.isPending || endSubjectSession.isPending}
            error={reviewError}
            onDismissError={() => setReviewError(null)}
          />
        </Suspense>
      )}
      {session}
    </>
  )
}
