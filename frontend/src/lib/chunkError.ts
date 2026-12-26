// Pezzo di pagina non arrivato (rete debole): Safari, Chrome e Firefox lo dicono in modi diversi;
// «evaluating 'e.XPage'» è l'import risolto a vuoto mentre la pagina si ricarica.
const CHUNK_ERROR = /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Unable to preload CSS|Loading chunk|evaluating '[\w$]+\.\w+Page'|reading '\w+Page'/i

export function isChunkLoadError(message: string): boolean {
  return CHUNK_ERROR.test(message)
}
