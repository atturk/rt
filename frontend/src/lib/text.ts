/** Minuscolo e senza accenti, per confronti "perché" = "perche". */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('it')
}
