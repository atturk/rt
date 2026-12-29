import { readFileBytes, sha256 } from '@/lib/fileBytes'

/** Condivide la lettura del PDF tra riconoscimento in archivio e anteprima locale. */
export function createPdfInputs() {
  const files = new WeakMap<File, { bytes: Promise<ArrayBuffer> | null; digest: Promise<string> } | null>()

  const getInput = (file: File) => {
    const cached = files.get(file)
    if (cached !== null) return cached
    const bytes = readFileBytes(file)
    const input = { bytes, digest: bytes.then(sha256) }
    files.set(file, input)
    return input
  }

  return {
    register(file: File) {
      if (/\.pdf$/i.test(file.name) && !files.has(file)) files.set(file, null)
    },
    digest(file: File) {
      return getInput(file)?.digest
    },
    async read(file: File) {
      const input = getInput(file)
      if (!input?.bytes) return readFileBytes(file)
      const bytes = input.bytes
      input.bytes = null
      // PDF.js trasferisce il buffer al worker. Calcola prima l'impronta sullo stesso buffer.
      await input.digest.catch(() => {})
      return bytes
    },
    release(file: File) {
      const input = files.get(file)
      if (input) input.bytes = null
    },
  }
}
