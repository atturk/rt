import { useRecallRules } from '@/api/recallRules'
import { isMacKeyboard } from '@/components/lesson/markdownShortcuts'
import { cleanComment, questionTypeId, typeLabel } from '@/lib/recall'
import type { HeldAnswer } from '@/lib/questionPool'
import {
  CalendarClock,
  Clock,
  MessageSquare,
  Pencil,
  SkipForward,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ApiError, errorMessage, type Schemas } from '@/api/client'
import { useStartDailyReview } from '@/api/dailyReview'
import type { Job } from '@/api/jobStatus'
import {
  BASE_RECALL_TYPES,
  useRecallTypes,
  useAnswer,
  useAnswerSeen,
  usePointsOpened,
  usePrefetchRecallStatic,
  useRecallHistory,
  useRegenerateQuestion,
  useSkip,
  useVote,
  type RecallQuestion,
  type RecallRoundRecord,
} from '@/api/recall'
import { AnswerComposer } from './AnswerComposer'
import { PointsBox } from './PointsBox'
import { QuestionLessonInfo } from './QuestionLessonInfo'
import { VastaFinalCard, VastaIntermediateThread, type VastaFinalState } from './VastaColloquium'
import { JobProgress } from '@/components/JobProgress'
import { QuestionEditModal } from '@/components/lesson/panels/QuestionEditModal'
import { MathText } from '@/components/MathText'
import { PageHeader } from '@/components/shell/PageHeader'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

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

/** Posto della domanda nel ripasso: la pagina Domande decide l'ordine, qui si pone una domanda. */
export type SessionQueue = {
  lessonTitle: string
  lessonDetails?: string
  position: number
  total: number
  hasMore: boolean
  postponing: boolean
  deleting: boolean
  /** Domanda scelta dai filtri: si apre anche se non è in scadenza. */
  practice: boolean
  /** Esiti da vedere dopo tutte le risposte. */
  later?: boolean
  /** Lezione e unità sopra la domanda. */
  showOrigin?: boolean
  /** Esiti ancora da vedere, quando le risposte sono finite. */
  resultsLeft?: number
  /** Quiz risposto prima: si mostra l'esito senza riproporlo. */
  held?: HeldAnswer
  /** Mette da parte l'esito e passa alla domanda dopo; assente quando si stanno già guardando gli esiti. */
  onHold?: (held?: HeldAnswer) => void
  /** Già risposta in passato: la nuova risposta non genera varianti. */
  seen: boolean
  /** Ripasso delle domande da porre della lezione: il server può rifornire il pool. */
  refill: boolean
  onAdvance: () => void
  /** Saltata: torna in fondo alle domande del ripasso. */
  onSkip: () => void
  /** Scartata: esce dal ripasso. */
  onRemove: () => void
  onDelete: () => void
  /** Rigenerata dal commento: al suo posto arriva la domanda nuova. */
  onReplace: (questionId: string) => void
  onPostpone?: () => void
  onReviewed: () => void
  onEnd: () => void
  onEvaluationLock: (locked: boolean) => void
  onAnswerComplete: (complete: boolean) => void
  onProgress: (progress: SessionProgress) => void
}

/** A che punto è la domanda aperta, per gli altri dispositivi con lo stesso ripasso. */
export type SessionProgress = {
  /** Risposta inviata: altrove si passa alla prossima. */
  taken: boolean
  /** Inviata, esito non ancora arrivato. */
  evaluating: boolean
  /** Risposta o testo in corso qui: la domanda resta anche se altrove si va avanti. */
  engaged: boolean
  /** Risposte già date a una vasta ancora aperta. */
  rounds: number
}

/** Una domanda del ripasso: risposta, esito, voto, commento, salta ed elimina. */
export function LightweightSession({ lessonId, questionId, queue }: {
  lessonId: number
  questionId: string
  queue: SessionQueue
}) {
  const { practice, refill, onReviewed, held, showOrigin = true } = queue
  const hold = queue.later ? queue.onHold : undefined
  const savedAnswerReviewed = useEffectEvent(onReviewed)
  const mac = typeof navigator !== 'undefined' && isMacKeyboard()
  const submitShortcut = mac ? '⌘ Invio' : 'Ctrl Invio'
  const types = useRecallTypes(lessonId).data ?? BASE_RECALL_TYPES

  // Valutazione delle risposte aperte: job in corso, poi esito letto dallo storico
  const [evaluationJob, setEvaluationJob] = useState<string | null>(null)
  const [evaluationRecovery, setEvaluationRecovery] = useState<EvaluationRecovery | null>(null)
  // Valutazione fallita (es. registrazione senza parlato): resta visibile l'errore e si può rispondere di nuovo
  const [failedEvaluationJob, setFailedEvaluationJob] = useState<string | null>(null)
  // Rigenerazione della domanda: job in corso
  const [regenerationJob, setRegenerationJob] = useState<string | null>(null)
  const [failedRegenerationJob, setFailedRegenerationJob] = useState<string | null>(null)
  const history = useRecallHistory(lessonId, false)

  // Hooks mutazioni
  const startQuestion = useStartDailyReview(lessonId).mutateAsync
  const prefetchStatic = usePrefetchRecallStatic()
  const answerSeen = useAnswerSeen(lessonId, queue.seen)
  const markSeen = answerSeen.mutateAsync
  const pointsOpenedMutation = usePointsOpened(lessonId)
  const answerMutation = useAnswer(lessonId, queue.seen)
  const voteMutation = useVote(lessonId)
  const submitAnswer = answerMutation.mutateAsync
  const votesEnabled = useRecallRules().data?.votes_enabled ?? true
  const regenerateMutation = useRegenerateQuestion(lessonId)
  const skipMutation = useSkip(lessonId)

  // Stato domanda corrente e risposta
  const [currentQuestion, setCurrentQuestion] = useState<RecallQuestion | null>(null)
  const [loadingNext, setLoadingNext] = useState<boolean>(true)
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null)
  const [writtenAnswer, setWrittenAnswer] = useState<string>('')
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
  const [editOpen, setEditOpen] = useState(false)
  const [recording, setRecording] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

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
      savedAnswerReviewed()
      void confirmEvaluation(currentQuestion.id, seq)
    })
  }, [currentQuestion, confirmEvaluation, showEvaluation])

  const load = useCallback(
    async () => {
      const seq = ++requestSeq.current
      setLoadingNext(true)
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
      setFailedRegenerationJob(null)
      setCurrentVote(null)
      setDiscardModalOpen(false)
      setSelectedReasons(new Set())
      setCommentModalOpen(false)
      setCommentText('')

      if (held) {
        setCurrentQuestion(held.question as RecallQuestion)
        setSelectedChoice(held.choice)
        setEvaluatedResult({ correct: held.correct, outcome: held.correct ? 'corretta' : 'sbagliata', explanation: held.explanation, correctIndex: held.correctIndex })
        setLoadingNext(false)
        return
      }
      try {
        const q: RecallQuestion = await startQuestion({ questionId, practice, refill })
        if (seq !== requestSeq.current) return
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
      } catch (err: unknown) {
        if (seq !== requestSeq.current) return
        setCurrentQuestion(null)
        // Già fatta su un altro dispositivo, o eliminata: si passa oltre.
        if (err instanceof ApiError && err.code === 'daily_question_unavailable') setUnavailable(true)
        else setNextError(errorMessage(err))
      } finally {
        if (seq === requestSeq.current) {
          setLoadingNext(false)
        }
      }
    },
    [questionId, practice, refill, startQuestion, held],
  )

  // Caricamento iniziale: la pagina monta una sessione nuova per ogni domanda.
  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) void load()
    })
    return () => {
      active = false
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- invalida le richieste ancora in corso all'uscita
      requestSeq.current++
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Risposta a quiz: il clic sull'alternativa è già la risposta (come nello Studio).
  // L'esito, la risposta giusta e la spiegazione li dice il server: /recall/next non li manda.
  const handleQuizAnswer = async (choice: number) => {
    if (!currentQuestion || isAnswered || busy) return
    setSelectedChoice(choice)
    try {
      const res = await submitAnswer({ questionId: currentQuestion.id, choice })
      const quiz = 'quiz' in res ? (res.quiz as Schemas['QuizResult']) : null
      if (hold) {
        prefetchStatic(lessonId)
        return hold({ question: currentQuestion, choice, correct: quiz?.correct ?? false, explanation: quiz?.question.explanation ?? undefined, correctIndex: quiz?.question.correct_index ?? undefined })
      }
      setEvaluatedResult({
        correct: quiz?.correct ?? false,
        outcome: quiz?.correct ? 'corretta' : 'sbagliata',
        explanation: quiz?.question.explanation ?? undefined,
        correctIndex: quiz?.question.correct_index ?? undefined,
      })
      onReviewed()
      prefetchStatic(lessonId)
    } catch (err) {
      setSelectedChoice(null)
      setGeneralError(err)
    }
  }

  const handlePointsOpened = () => {
    if (!currentQuestion) return
    if (pointsOpenedSentRef.current.has(currentQuestion.id)) return
    pointsOpenedSentRef.current.add(currentQuestion.id)
    pointsOpenedMutation.mutate(currentQuestion.id)
  }

  // Risposta aperta scritta
  const handleWrittenAnswer = async () => {
    if (busy || !writtenAnswer.trim() || !currentQuestion) return
    const hasPointsVasta = currentQuestion.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
    try {
      const result = await submitAnswer({
        questionId: currentQuestion.id,
        answer: writtenAnswer.trim(),
        ...(hasPointsVasta ? { round: vastaRounds.length + 1 } : {}),
      })
      setFailedEvaluationJob(null)
      // Le vaste si completano a giri: il primo si valuta intanto, gli altri alla fine.
      if (result.job && hold) return hold()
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
        onReviewed()
        void confirmEvaluation(id, seq)
        prefetchStatic(lessonId)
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
    if (busy || !followupAnswer.trim() || !currentQuestion) return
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
    if (busy || !currentQuestion) return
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
    if (busy || !currentQuestion) return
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
    if (busy || !currentQuestion) return
    const hasPointsVasta = currentQuestion.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
    try {
      const res = await submitAnswer({
        questionId: currentQuestion.id,
        dontKnow: true,
        ...(hasPointsVasta ? { round: vastaRounds.length + 1 } : {}),
      })
      if (res.job) {
        if (hold) return hold()
        setEvaluationJob(res.job.job_id)
        return
      }
      const quiz = 'quiz' in res ? (res.quiz as Schemas['QuizResult']) : null
      if (hold) {
        prefetchStatic(lessonId)
        return hold({ question: currentQuestion, choice: null, correct: false, explanation: quiz?.question.explanation ?? currentQuestion.explanation ?? undefined, correctIndex: quiz?.question.correct_index ?? undefined })
      }
      setEvaluatedResult({
        correct: false,
        outcome: 'sbagliata',
        explanation: quiz?.question.explanation ?? currentQuestion.explanation ?? undefined,
        correctIndex: quiz?.question.correct_index ?? undefined,
      })
      onReviewed()
      prefetchStatic(lessonId)
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Salta domanda
  const handleSkip = async () => {
    if (!currentQuestion) return
    try {
      await skipMutation.mutateAsync(currentQuestion.id)
      queue.onSkip()
    } catch (err) {
      setGeneralError(err)
    }
  }

  // Voto
  const handleVote = (voteType: 'up' | 'down') => {
    if (!currentQuestion) return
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
    if (!currentQuestion) return
    const reasons = Array.from(selectedReasons)
    voteMutation.mutate({
      questionId: currentQuestion.id,
      vote: 'down',
      reasons,
    })
    setDiscardModalOpen(false)
    queue.onRemove()
  }

  // Commenta e rigenera
  const handleCommentRegenerate = async () => {
    if (!currentQuestion || !commentText.trim()) return
    try {
      const res = await regenerateMutation.mutateAsync({
        questionId: currentQuestion.id,
        comment: commentText.trim(),
      })
      setCommentModalOpen(false)
      if (res && typeof res === 'object' && 'job_id' in res && (res as { job_id?: string }).job_id) {
        setRegenerationJob((res as { job_id: string }).job_id)
      }
    } catch (err) {
      setGeneralError(err)
    }
  }

  const regenerationFinished = (state: string, job: Job) => {
    const replacement = (job?.result as { question?: { id?: string } } | null)?.question?.id
    // Se non riesce, l'errore del lavoro resta sotto la domanda.
    if (state === 'succeeded' && replacement) queue.onReplace(replacement)
    else setFailedRegenerationJob(regenerationJob)
    setRegenerationJob(null)
  }

  const isQuiz = currentQuestion?.type === 'quiz'
  const isVastaWithPoints = currentQuestion?.type === 'vasta' && (currentQuestion.punti?.length ?? 0) > 0
  const isAnswered = evaluatedResult !== null || vastaFinal !== null
  const evaluationLocked = answerMutation.isPending || evaluationJob !== null || evaluationRecovery !== null
  const { onEvaluationLock, onAnswerComplete, onProgress } = queue
  const answerComplete = isAnswered && !evaluatedResult?.domandaFollowup
  useEffect(() => {
    onEvaluationLock(evaluationLocked)
  }, [onEvaluationLock, evaluationLocked])
  useEffect(() => {
    onAnswerComplete(answerComplete)
  }, [onAnswerComplete, answerComplete])
  const rounds = vastaFinal ? 0 : vastaRounds.length
  const taken = isAnswered || (evaluationLocked && !isVastaWithPoints)
  const engaged = isAnswered || evaluationLocked || recording || regenerationJob !== null || Boolean(writtenAnswer.trim() || followupAnswer.trim())
    || editOpen || commentModalOpen || discardModalOpen
  useEffect(() => {
    onProgress({ taken, evaluating: evaluationLocked, engaged, rounds })
  }, [onProgress, taken, evaluationLocked, engaged, rounds])
  const remove = useEffectEvent(queue.onRemove)
  useEffect(() => {
    if (unavailable) remove()
  }, [unavailable])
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
    skipMutation.isPending ||
    queue.postponing ||
    queue.deleting
  const busy = sessionBusy || evaluationLocked
  const canLeave = !isAnswered && !evaluationLocked && vastaRounds.length === 0

  const optionLetters = ['A', 'B', 'C', 'D']

  return (
    <div className="flex flex-col gap-5">
          <ActionErrorAlert error={generalError} onDismiss={() => setGeneralError(null)} />

          {nextError && (
            <div className="rounded-lg border border-danger/30 bg-danger-soft p-4" data-testid="recall-next-error">
              <p className="text-body text-danger">{nextError}</p>
              <div className="mt-3 flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void load()}>
                  Riprova
                </Button>
                <Button variant="outline" size="sm" onClick={queue.onRemove}>Salta</Button>
                <Button variant="ghost" size="sm" onClick={queue.onEnd}>
                  Termina
                </Button>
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
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-end gap-3 border-t pt-3">
                <Button variant="outline" onClick={queue.onEnd} disabled={busy}>
                  Termina
                </Button>
              </div>
            </div>
          )}

          {/* Domanda corrente */}
          {!loadingNext && currentQuestion && (
            <div className="flex flex-col gap-4" data-testid="recall-question" data-question-id={currentQuestion.id} data-type={questionTypeId(currentQuestion)}>
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-1 text-meta text-muted-foreground" data-testid="recall-question-meta">
                  <span>{typeLabel(questionTypeId(currentQuestion), types)}{showOrigin && ` · unità ${currentQuestion.unit_ids.join(', ')}`}</span>
                  {showOrigin && <QuestionLessonInfo title={queue.lessonTitle} details={queue.lessonDetails} />}
                  <span>· {queue.resultsLeft ? (queue.resultsLeft === 1 ? 'ultimo esito' : `esiti, ne restano ${queue.resultsLeft}`) : `${queue.position} di ${queue.total}`}</span>
                </div>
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
                      onRecording={setRecording}
                      onDontKnow={() => void handleDontKnow()}
                      submitShortcut={submitShortcut}
                      lessonId={lessonId}
                      resetKey={`${currentQuestion.id}:vasta:${vastaRounds.length}`}
                    />
                  )}
                  {!isAnswered && !evaluationJob && !(isVastaWithPoints && vastaRounds.length > 0) && (
                    <AnswerComposer
                      value={writtenAnswer}
                      onChange={setWrittenAnswer}
                      onSubmit={() => void handleWrittenAnswer()}
                      onDontKnow={() => void handleDontKnow()}
                      onRecording={setRecording}
                      busy={busy}
                      placeholder="Scrivi qui la tua risposta…"
                      ariaLabel="Risposta scritta"
                      rows={4}
                      submitShortcut={submitShortcut}
                      lessonId={lessonId}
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
              {failedRegenerationJob && !regenerationJob && (
                <JobProgress jobId={failedRegenerationJob} label="Rigenerazione della domanda" />
              )}

              {/* Scheda Esito */}
              {isAnswered && isVastaWithPoints && vastaFinal && (
                <VastaFinalCard
                  points={currentQuestion.punti!}
                  rounds={vastaRounds}
                  covered={vastaCovered}
                  finalState={vastaFinal}
                  unitIds={currentQuestion.unit_ids}
                  activeLessonId={lessonId}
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
                  {currentQuestion.unit_ids.length > 0 && (
                    <p className="mt-2 text-meta">
                      <Link
                        to={`/studio/lezione/${lessonId}?unita=${encodeURIComponent(currentQuestion.unit_ids[0])}`}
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
                          onRecording={setRecording}
                          busy={busy}
                          placeholder="Scrivi qui la tua risposta di approfondimento..."
                          ariaLabel="Risposta di approfondimento"
                          rows={3}
                          submitShortcut={submitShortcut}
                          lessonId={lessonId}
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
                <div className="flex flex-wrap items-center gap-1.5">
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
                  {/* Prima di rispondere si salta (la domanda torna in fondo al ripasso); "Prossima"
                      compare dopo la risposta, quando non lascia niente a metà. */}
                  {canLeave && (
                    <IconButton
                      label="Salta la domanda"
                      icon={SkipForward}
                      disabled={busy}
                      unavailable={queue.hasMore ? null : 'è l’ultima'}
                      onClick={handleSkip}
                    />
                  )}
                  {queue.onPostpone && canLeave && (
                    <IconButton label="Rimanda a domani" icon={CalendarClock} disabled={busy} onClick={queue.onPostpone} />
                  )}
                  <span className="mx-1 h-5 w-px bg-border" aria-hidden />
                  <IconButton label="Modifica la domanda" icon={Pencil} disabled={busy} onClick={() => setEditOpen(true)} />
                  <IconButton label="Elimina la domanda" icon={Trash2} disabled={busy} onClick={queue.onDelete} />
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <Button variant="outline" onClick={queue.onEnd} disabled={sessionBusy}>Termina</Button>
                  {answerComplete && (
                    <Button disabled={busy} onClick={queue.onAdvance}>{queue.hasMore ? 'Prossima' : 'Fine'}</Button>
                  )}
                </div>
              </div>
            </div>
          )}
      {editOpen && currentQuestion && (
        <QuestionEditModal lessonId={lessonId} question={currentQuestion} open onClose={() => setEditOpen(false)}
          onSaved={() => void load()} />
      )}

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
}
