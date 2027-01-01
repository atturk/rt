import { usePreference } from '@/lib/preferences'

export type BoardPosition = 'vertical' | 'horizontal'
/** Cosa mostra la vista divisa quando si apre. */
export type SplitContent = 'last' | 'board' | 'unit' | 'lesson'

export const useStudyMinute = () => usePreference('study.minuto-sotto-titolo', true)
export const useStudyBoardPosition = () => usePreference<BoardPosition>('study.lavagna', 'vertical')
export const useStudySplitContent = () => usePreference<SplitContent>('study.vista-divisa-contenuto', 'last')
/** Lavagna accanto al testo invece che nella vista divisa. */
export const useFloatingBoard = () => usePreference('study.lavagna-flottante', false)
