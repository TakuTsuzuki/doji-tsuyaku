export type ResourceKind =
  | 'meeting' | 'utterance' | 'recording' | 'auth' | 'relay'
  | 'audioRoute' | 'helper' | 'artifact' | 'mixer'

export type ResourceKey = Readonly<{ kind: ResourceKind; resourceId: string }>
export type EpochToken = Readonly<{ key: ResourceKey; epoch: number }>
export type EpochStatus = 'open' | 'sealed' | 'invalid'

export type StaleEpoch = Readonly<{
  ok: false
  code: 'StaleEpoch'
  resource: ResourceKey
  expectedCurrentEpoch: number | null
  receivedExpectedEpoch: number | null
}>

export type OpenEpochResult =
  | { ok: true; token: EpochToken }
  | { ok: false; reason: 'parent-not-accepting' | 'live-epoch-exists' }
  | StaleEpoch

export type EpochMutationResult =
  | { ok: true; status: EpochStatus }
  | { ok: false; reason: 'stale-token' | 'already-invalid' }

export type ExternalEpochResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'StaleEpoch'; resource: ResourceKey; expectedEpoch: number | null; receivedEpoch: number }

export interface EpochRegistry {
  openExpected(key: ResourceKey, expectedCurrentEpoch: number | null, parents?: readonly EpochToken[]): OpenEpochResult
  seal(token: EpochToken): EpochMutationResult
  invalidate(token: EpochToken): EpochMutationResult
  status(token: EpochToken): EpochStatus
  currentEpoch(key: ResourceKey): number | null
  isDescendantOrSame(child: EpochToken, parent: EpochToken): boolean
  canAdmit(token: EpochToken): boolean
  canCommit(token: EpochToken): boolean
  onInvalidate(token: EpochToken, cb: () => void): () => void
}

const keyOf = (key: ResourceKey): string => `${key.kind}:${key.resourceId}`

/** Single synchronous admission lane. JS run-to-completion is its linearization point. */
export function createEpochRegistry(): EpochRegistry {
  const current = new Map<string, EpochToken>()
  const statuses = new Map<EpochToken, EpochStatus>()
  const parents = new Map<EpochToken, readonly EpochToken[]>()
  const invalidationListeners = new Map<EpochToken, Set<() => void>>()

  const ancestorsAccept = (token: EpochToken, allowSealed: boolean): boolean => {
    const own = statuses.get(token)
    if (own !== 'open' && !(allowSealed && own === 'sealed')) return false
    return (parents.get(token) ?? []).every((parent) => ancestorsAccept(parent, allowSealed))
  }
  const notifySubtree = (invalidated: EpochToken): void => {
    for (const token of statuses.keys()) {
      if (!api.isDescendantOrSame(token, invalidated)) continue
      const listeners = invalidationListeners.get(token)
      if (!listeners) continue
      invalidationListeners.delete(token)
      for (const listener of listeners) listener()
    }
  }

  const api: EpochRegistry = {
    openExpected(key, expectedCurrentEpoch, parentTokens = []) {
      const id = keyOf(key)
      const existing = current.get(id)
      const actual = existing?.epoch ?? null
      if (actual !== expectedCurrentEpoch) {
        return { ok: false, code: 'StaleEpoch', resource: key, expectedCurrentEpoch: actual, receivedExpectedEpoch: expectedCurrentEpoch }
      }
      if (existing && statuses.get(existing) !== 'invalid') return { ok: false, reason: 'live-epoch-exists' }
      if (parentTokens.some((parent) => !ancestorsAccept(parent, false))) return { ok: false, reason: 'parent-not-accepting' }
      const token: EpochToken = Object.freeze({ key: Object.freeze({ ...key }), epoch: (actual ?? 0) + 1 })
      current.set(id, token)
      statuses.set(token, 'open')
      parents.set(token, Object.freeze([...parentTokens]))
      return { ok: true, token }
    },
    seal(token) {
      if (current.get(keyOf(token.key)) !== token) return { ok: false, reason: 'stale-token' }
      const status = statuses.get(token)
      if (status === 'invalid') return { ok: false, reason: 'already-invalid' }
      statuses.set(token, 'sealed')
      return { ok: true, status: 'sealed' }
    },
    invalidate(token) {
      if (current.get(keyOf(token.key)) !== token) return { ok: false, reason: 'stale-token' }
      if (statuses.get(token) === 'invalid') return { ok: false, reason: 'already-invalid' }
      statuses.set(token, 'invalid')
      notifySubtree(token)
      return { ok: true, status: 'invalid' }
    },
    status: (token) => statuses.get(token) ?? 'invalid',
    currentEpoch: (key) => current.get(keyOf(key))?.epoch ?? null,
    isDescendantOrSame(child, parent) {
      if (child === parent) return true
      const seen = new Set<EpochToken>()
      const queue = [...(parents.get(child) ?? [])]
      while (queue.length > 0) {
        const next = queue.shift()!
        if (next === parent) return true
        if (seen.has(next)) continue
        seen.add(next)
        queue.push(...(parents.get(next) ?? []))
      }
      return false
    },
    canAdmit: (token) => ancestorsAccept(token, false),
    canCommit: (token) => ancestorsAccept(token, true),
    onInvalidate(token, cb) {
      if (!ancestorsAccept(token, true)) { cb(); return () => undefined }
      const set = invalidationListeners.get(token) ?? new Set()
      set.add(cb)
      invalidationListeners.set(token, set)
      return () => set.delete(cb)
    }
  }
  return api
}
