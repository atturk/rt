const identities = new WeakMap<File, number>()
let lastIdentity = 0

export function fileIdentity(file: File): number {
  const existing = identities.get(file)
  if (existing !== undefined) return existing
  const identity = ++lastIdentity
  identities.set(file, identity)
  return identity
}
