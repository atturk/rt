import { usePreference } from './preferences'

export function useRecallReviewPreference() {
  return usePreference('recall.riepilogo-finale', false)
}
