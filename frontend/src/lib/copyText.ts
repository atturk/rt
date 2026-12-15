export async function copyFromRequest(load: () => Promise<string>): Promise<void> {
  if (
    typeof window !== 'undefined' &&
    typeof window.ClipboardItem === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  ) {
    const item = new window.ClipboardItem({
      'text/plain': load().then((text) => new Blob([text], { type: 'text/plain' })),
    })
    await navigator.clipboard.write([item])
    return
  }
  if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
    throw new Error('Copia negli appunti non supportata in questo browser.')
  }
  const text = await load()
  await navigator.clipboard.writeText(text)
}
