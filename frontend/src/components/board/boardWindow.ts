/** Apre la lavagna in una finestra separata: nell'app una finestra di RT, nel browser una scheda. */
export function openBoardWindow(lessonId: number): void {
  const open = window.pywebview?.api?.apri_lavagna
  if (open) void Promise.resolve(open(lessonId)).catch(() => {})
  else window.open(`/lavagna/${lessonId}`, `rt-lavagna-${lessonId}`)?.focus()
}
