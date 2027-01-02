/** Schermata di esportazione delle lezioni indicate. */
export const exportPath = (lessonIds: readonly number[]) => `/esporta?lezioni=${lessonIds.join(',')}`
