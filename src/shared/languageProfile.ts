/**
 * T104 catalog/profile consumer.
 *
 * Production catalog values are injected from T105's generated artifact.  This
 * module intentionally contains no copied language-ID array or capability rows.
 */
import { KNOWN_LANGUAGE_IDS, type KnownLanguageId as GeneratedKnownLanguageId } from './generated/languageCapabilities'

export type KnownLanguageId = GeneratedKnownLanguageId
export type ProfileLanguageId = KnownLanguageId
export type LanguageMode = 'listen' | 'consecutive' | 'simultaneous'
export type LanguagePath = 'local' | 'direct' | 'relay'

export function isKnownLanguageId(value: unknown): value is KnownLanguageId {
  return typeof value === 'string' && (KNOWN_LANGUAGE_IDS as readonly string[]).includes(value)
}

export interface CatalogSnapshotIdentity {
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
}

export interface ListedLanguage {
  readonly id: KnownLanguageId
  readonly labelJa: string
  readonly endonym: string
  readonly searchAliases: readonly string[]
  readonly regionTags: readonly string[]
  readonly status: 'listed'
}

export interface KnownLanguageTombstone {
  readonly id: KnownLanguageId
  readonly labelJa: string
  readonly endonym: string
  readonly status: 'suspended' | 'retired'
  readonly disposition:
    | { readonly reason: 'quality_regression'; readonly newSession: 'blocked'; readonly existingSession: 'finish_current'; readonly reconnect: 'blocked' }
    | { readonly reason: 'security_or_harm'; readonly newSession: 'blocked'; readonly existingSession: 'global_incident_stop_required'; readonly reconnect: 'blocked' }
    | { readonly reason: 'retired'; readonly newSession: 'blocked'; readonly existingSession: 'finish_current'; readonly reconnect: 'blocked' }
}

export interface AvailableCapability {
  readonly id: string
  readonly source: KnownLanguageId
  readonly target: KnownLanguageId
  readonly mode: LanguageMode
  readonly path: LanguagePath
  readonly providerSnapshot: string
  readonly evidenceId: string
  readonly status: 'release_available' | 'business_verified'
}

export interface LanguageCatalog {
  readonly identity: CatalogSnapshotIdentity
  readonly listed: readonly ListedLanguage[]
  readonly tombstones: readonly KnownLanguageTombstone[]
  readonly capabilities: readonly AvailableCapability[]
  readonly acceptedPredecessors?: readonly CatalogSnapshotIdentity[]
}

export interface LanguageProfileV1 {
  readonly schemaVersion: 1
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly status: 'complete'
  readonly primaryLanguage: ProfileLanguageId
  readonly enabledLanguages: readonly ProfileLanguageId[]
  readonly defaultMeetingLanguage: ProfileLanguageId
  readonly preferredMode: LanguageMode
}

export interface LanguageProfileDraft {
  readonly schemaVersion: 1
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly primaryLanguage: KnownLanguageId | null
  readonly enabledLanguages: readonly KnownLanguageId[]
  readonly defaultMeetingLanguage: KnownLanguageId | null
  readonly preferredMode: LanguageMode | null
  readonly confirmedThroughStep: 0 | 1 | 2
  readonly migrationNotice: 'none' | 'legacy_pair' | 'legacy_auto' | 'repair'
  readonly removedLanguageConfirmation: null | {
    readonly previousPrimary: KnownLanguageId
    readonly nextPrimary: ProfileLanguageId
    readonly removed: readonly KnownLanguageId[]
  }
}

export interface LanguageSetupProgressV1 {
  readonly storageVersion: 1
  readonly kind: 'incomplete'
  readonly progressRevision: number
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly currentStep: 1 | 2 | 3
  readonly draft: LanguageProfileDraft
}

export type SaveLanguageSetupProgressCommand = {
  readonly kind: 'save_setup_progress'
  readonly clientSaveSequence: number
  readonly expectedProgressRevision: number
  readonly progress: LanguageSetupProgressV1
}

export type FlushLanguageSetupProgressCommand = {
  readonly kind: 'flush_setup_progress'
  readonly throughClientSaveSequence: number
  readonly expectedProgressRevision: number
}

export type RetryLanguageHydrateCommand = {
  readonly kind: 'retry_language_hydrate'
  readonly failedHydrateGeneration: number
}

export type LanguageSetupLifecycleCommand =
  | SaveLanguageSetupProgressCommand
  | FlushLanguageSetupProgressCommand
  | RetryLanguageHydrateCommand

export type LanguageSetupProgressResult =
  | { readonly kind: 'setup_progress_saved'; readonly clientSaveSequence: number; readonly progressRevision: number }
  | { readonly kind: 'setup_progress_flushed'; readonly throughClientSaveSequence: number; readonly progressRevision: number }
  | { readonly kind: 'stale_setup_progress'; readonly clientSaveSequence: number; readonly currentProgressRevision: number }
  | { readonly kind: 'setup_lifecycle_failed'; readonly operation: 'save' | 'flush'; readonly code: 'write_failed' | 'flush_failed'; readonly retryable: true; readonly progressRevision: number }
  | { readonly kind: 'hydrate_retry_started'; readonly hydrateGeneration: number }
  | { readonly kind: 'stale_hydrate_generation'; readonly currentHydrateGeneration: number }

export type LanguageUpdateCheckResult = {
  readonly kind: 'unavailable'
  readonly reason: 'updater_not_configured'
}

export type LanguageCommand =
  | { readonly kind: 'complete_setup'; readonly expectedSnapshotRevision: number; readonly profile: LanguageProfileV1 }
  | { readonly kind: 'save_profile'; readonly expectedSnapshotRevision: number; readonly profile: LanguageProfileV1 }
  | { readonly kind: 'change_active_capability'; readonly expectedSnapshotRevision: number; readonly pair: LanguagePair; readonly mode: LanguageMode }

function assertCanonicalValue(value: unknown, seen: Set<object>): void {
  if (typeof value === 'number' && (!Number.isFinite(value) || !Number.isSafeInteger(value))) {
    throw new Error('non_canonical_number')
  }
  if (typeof value === 'string' && /[\uD800-\uDFFF]/u.test(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('lone_surrogate')
        index += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        throw new Error('lone_surrogate')
      }
    }
  }
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) throw new Error('cyclic_value')
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === undefined) throw new Error('undefined_value')
      assertCanonicalValue(item, seen)
    }
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      if (item === undefined) throw new Error('undefined_value')
      assertCanonicalValue(item, seen)
    }
  }
  seen.delete(value)
}

function sortedJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJsonValue)
  if (!value || typeof value !== 'object') return value
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    result[key] = sortedJsonValue(source[key])
  }
  return result
}

export function canonicalLanguageSetupBytes(progress: LanguageSetupProgressV1): Buffer {
  assertCanonicalValue(progress, new Set())
  return Buffer.from(`${JSON.stringify(sortedJsonValue(progress))}\n`, 'utf8')
}

export function isLanguageSetupProgressV1(value: unknown): value is LanguageSetupProgressV1 {
  if (!value || typeof value !== 'object') return false
  const progress = value as Partial<LanguageSetupProgressV1>
  const draft = progress.draft as Partial<LanguageProfileDraft> | undefined
  return (
    progress.storageVersion === 1 &&
    progress.kind === 'incomplete' &&
    Number.isSafeInteger(progress.progressRevision) &&
    (progress.progressRevision ?? 0) >= 1 &&
    (progress.currentStep === 1 || progress.currentStep === 2 || progress.currentStep === 3) &&
    typeof progress.catalogRevision === 'string' &&
    typeof progress.catalogManifestSha256 === 'string' &&
    draft?.schemaVersion === 1 &&
    draft.catalogRevision === progress.catalogRevision &&
    draft.catalogManifestSha256 === progress.catalogManifestSha256 &&
    draft.confirmedThroughStep === progress.currentStep - 1 &&
    Array.isArray(draft.enabledLanguages)
  )
}

export type SetupReason =
  | 'fresh_install'
  | 'legacy_pair'
  | 'legacy_auto_requires_target'
  | 'invalid_profile'
  | 'primary_removed_from_catalog'

export type LanguageProfileState =
  | { readonly kind: 'needs_setup'; readonly reason: SetupReason; readonly draft: LanguageProfileDraft; readonly setupProgressRevision?: number }
  | { readonly kind: 'ready'; readonly profile: LanguageProfileV1 }
  | { readonly kind: 'future_version'; readonly foundVersion: number }
  | { readonly kind: 'catalog_update_required'; readonly foundRevision: string; readonly currentRevision: string }
  | { readonly kind: 'catalog_integrity_error' }
  | { readonly kind: 'setup_progress_corrupt'; readonly reason: 'malformed_json' | 'schema_invalid' | 'step_invariant' | 'invalid_storage_version'; readonly rawSha256: string }
  | { readonly kind: 'setup_progress_future_version'; readonly foundVersion: number }
  | { readonly kind: 'read_error'; readonly retryable: true }

export interface LanguagePair {
  readonly myLanguage: ProfileLanguageId
  readonly meetingLanguage: ProfileLanguageId
}

export interface CapabilityApplications {
  readonly local:
    | { readonly kind: 'not_required' }
    | { readonly kind: 'required'; readonly directionalCapabilityIds: readonly [string, string] }
  readonly cloud:
    | { readonly kind: 'not_required' }
    | { readonly kind: 'required'; readonly path: 'direct' | 'relay'; readonly directionalCapabilityIds: readonly [string, string] }
}

const runnableCapability = Symbol('runnableCapability')

export interface RunnableCapabilitySelection {
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: LanguageMode
  readonly displayPath: LanguagePath
  readonly applications: CapabilityApplications
  readonly [runnableCapability]: true
}

export interface EpochPair {
  readonly activeEpoch: number
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: LanguageMode
  readonly displayPath: LanguagePath
  readonly applications: CapabilityApplications
}

interface ApplicationEpochBase {
  readonly activeEpoch: number
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: LanguageMode
  readonly directionalCapabilityIds: readonly [string, string]
}

export interface LocalAppliedEpoch extends ApplicationEpochBase {
  readonly application: 'local'
  readonly path: 'local'
}

export interface CloudApplicationEpoch extends ApplicationEpochBase {
  readonly application: 'cloud'
  readonly path: 'direct' | 'relay'
}

export type CloudAttemptEpoch = CloudApplicationEpoch
export type RelayCloudAttemptEpoch = CloudApplicationEpoch & { readonly path: 'relay' }
export type TerminalCloudReason =
  | 'forbidden'
  | 'frozen'
  | 'nonretryable_4403'
  | 'catalog_stale'
  | 'unsupported_language_pair'
  | 'credential_missing'
  | 'credential_invalid'
  | 'provider_unavailable_nonretryable'

export interface LanguageControllerSnapshot {
  readonly hydration: 'loading' | 'needs_setup' | 'ready' | 'error'
  readonly hydrateGeneration: number
  readonly profile?: LanguageProfileV1
  readonly reason?: string
  readonly draft?: LanguageProfileDraft
  /** needs_setup再開時のCAS基準。無し=progress fileなしのrevision 0。 */
  readonly setupProgressRevision?: number
  readonly issue?: unknown
  readonly preferredPair: LanguagePair | null
  readonly preferredMode: LanguageMode | null
  readonly committed: EpochPair | null
  readonly pending: EpochPair | null
  readonly localApplied: LocalAppliedEpoch | null
  readonly cloudAttempt: CloudAttemptEpoch | null
  readonly cloudApplied: CloudApplicationEpoch | null
  readonly pinnedActiveLanguages: readonly KnownLanguageId[]
  readonly snapshotRevision: number
  readonly epochCounter: number
  readonly phase: 'stable' | 'starting' | 'switching' | 'degraded'
  readonly localApplication:
    | { readonly kind: 'not_required' }
    | { readonly kind: 'pending' }
    | { readonly kind: 'applied' }
    | { readonly kind: 'unavailable'; readonly reason: string }
  readonly cloudPath: 'none' | 'direct' | 'relay'
  readonly cloudApplication:
    | { readonly kind: 'not_required' }
    | { readonly kind: 'pending' }
    | { readonly kind: 'applied' }
    | { readonly kind: 'degraded'; readonly retryable: true; readonly reason: string }
    | { readonly kind: 'unavailable'; readonly retryable: false; readonly reason: TerminalCloudReason }
  readonly pendingMessage: string | null
}

function listedIds(catalog: LanguageCatalog): Set<string> {
  return new Set(catalog.listed.map((language) => language.id))
}

function exactDirections(
  source: string,
  target: string,
  mode: LanguageMode,
  path: LanguagePath,
  catalog: LanguageCatalog
): readonly [AvailableCapability, AvailableCapability] | null {
  const forward = catalog.capabilities.find(
    (row) => row.source === source && row.target === target && row.mode === mode && row.path === path
  )
  const reverse = catalog.capabilities.find(
    (row) => row.source === target && row.target === source && row.mode === mode && row.path === path
  )
  return forward && reverse ? [forward, reverse] : null
}

export function hasAnyBidirectionalAvailable(
  source: string,
  target: string,
  catalog: LanguageCatalog
): boolean {
  return catalog.capabilities.some(
    (row) => row.source === source && row.target === target && exactDirections(source, target, row.mode, row.path, catalog)
  )
}

export function canonicalizeEnabledLanguages(
  ids: readonly KnownLanguageId[],
  catalog: LanguageCatalog
): KnownLanguageId[] {
  const requested = new Set(ids)
  return catalog.listed.filter((language) => requested.has(language.id)).map((language) => language.id)
}

export type ProfileValidation =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason:
        | 'schema_invalid'
        | 'catalog_integrity_error'
        | 'catalog_update_required'
        | 'language_unavailable'
        | 'pair_unavailable'
    }

export function validateLanguageProfile(
  profile: LanguageProfileV1,
  catalog: LanguageCatalog
): ProfileValidation {
  if (profile.catalogRevision === catalog.identity.catalogRevision) {
    if (profile.catalogManifestSha256 !== catalog.identity.catalogManifestSha256) {
      return { ok: false, reason: 'catalog_integrity_error' }
    }
  } else {
    const accepted = catalog.acceptedPredecessors?.some(
      (identity) =>
        identity.catalogRevision === profile.catalogRevision &&
        identity.catalogManifestSha256 === profile.catalogManifestSha256
    )
    if (!accepted) return { ok: false, reason: 'catalog_update_required' }
  }

  if (
    profile.schemaVersion !== 1 ||
    profile.status !== 'complete' ||
    !['listen', 'consecutive', 'simultaneous'].includes(profile.preferredMode) ||
    profile.enabledLanguages.length < 2 ||
    new Set(profile.enabledLanguages).size !== profile.enabledLanguages.length ||
    profile.primaryLanguage === profile.defaultMeetingLanguage ||
    !profile.enabledLanguages.includes(profile.primaryLanguage) ||
    !profile.enabledLanguages.includes(profile.defaultMeetingLanguage)
  ) {
    return { ok: false, reason: 'schema_invalid' }
  }

  const known = listedIds(catalog)
  if (profile.enabledLanguages.some((id) => !known.has(id))) {
    return { ok: false, reason: 'language_unavailable' }
  }
  if (
    canonicalizeEnabledLanguages(profile.enabledLanguages, catalog).some(
      (id, index) => id !== profile.enabledLanguages[index]
    )
  ) {
    return { ok: false, reason: 'schema_invalid' }
  }
  if (
    profile.enabledLanguages.some(
      (id) => id !== profile.primaryLanguage && !hasAnyBidirectionalAvailable(profile.primaryLanguage, id, catalog)
    )
  ) {
    return { ok: false, reason: 'language_unavailable' }
  }
  const pairRunnable = (['local', 'direct', 'relay'] as const).some((path) =>
    exactDirections(profile.primaryLanguage, profile.defaultMeetingLanguage, profile.preferredMode, path, catalog)
  )
  return pairRunnable ? { ok: true } : { ok: false, reason: 'pair_unavailable' }
}

function localeLanguage(locale: string): KnownLanguageId | null {
  const normalized = locale.replace('_', '-').toLowerCase()
  if (normalized === 'ja' || normalized.startsWith('ja-')) return 'ja'
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en'
  if (normalized === 'ko' || normalized.startsWith('ko-')) return 'ko'
  if (normalized === 'zh-cn' || normalized === 'zh-sg' || normalized === 'zh-hans' || normalized.startsWith('zh-hans-')) return 'zh-Hans'
  return null
}

function baseDraft(catalog: LanguageCatalog): LanguageProfileDraft {
  return {
    schemaVersion: 1,
    catalogRevision: catalog.identity.catalogRevision,
    catalogManifestSha256: catalog.identity.catalogManifestSha256,
    primaryLanguage: null,
    enabledLanguages: [],
    defaultMeetingLanguage: null,
    preferredMode: null,
    confirmedThroughStep: 0,
    migrationNotice: 'none',
    removedLanguageConfirmation: null
  }
}

export function createFreshLanguageDraft(locale: string, catalog: LanguageCatalog): LanguageProfileDraft {
  const primary = localeLanguage(locale)
  if (!primary || !listedIds(catalog).has(primary)) return baseDraft(catalog)
  const recommended: KnownLanguageId[] =
    primary === 'ja'
      ? (['ja', 'en', 'zh-Hans', 'ko'] satisfies KnownLanguageId[]).filter(
          (id) => id === primary || hasAnyBidirectionalAvailable(primary, id, catalog)
        )
      : [primary]
  return { ...baseDraft(catalog), primaryLanguage: primary, enabledLanguages: recommended }
}

function legacyId(value: unknown): KnownLanguageId | null {
  if (value === 'zh') return 'zh-Hans'
  return isKnownLanguageId(value) ? value : null
}

export function migrateLegacyLanguageSettings(
  raw: Record<string, unknown>,
  catalog: LanguageCatalog,
  locale = ''
): LanguageProfileState {
  if (typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1) {
    return { kind: 'future_version', foundVersion: raw.schemaVersion }
  }
  const myLanguage = legacyId(raw.myLang)
  const meetingLanguage = legacyId(raw.meetingLang)
  if (raw.meetingLang === 'auto') {
    return {
      kind: 'needs_setup',
      reason: 'legacy_auto_requires_target',
      draft: {
        ...baseDraft(catalog),
        primaryLanguage: myLanguage,
        enabledLanguages: myLanguage ? [myLanguage] : [],
        migrationNotice: 'legacy_auto'
      }
    }
  }
  if (!myLanguage || !meetingLanguage || myLanguage === meetingLanguage) {
    return { kind: 'needs_setup', reason: 'fresh_install', draft: createFreshLanguageDraft(locale, catalog) }
  }
  const requested = new Set([myLanguage, meetingLanguage])
  const enabledLanguages = catalog.listed.filter((language) => requested.has(language.id)).map((language) => language.id)
  return {
    kind: 'needs_setup',
    reason: 'legacy_pair',
    draft: {
      ...baseDraft(catalog),
      primaryLanguage: myLanguage,
      enabledLanguages,
      defaultMeetingLanguage: meetingLanguage,
      migrationNotice: 'legacy_pair'
    }
  }
}

function searchableText(language: ListedLanguage): string {
  return [language.id, language.labelJa, language.endonym, ...language.searchAliases, ...language.regionTags]
    .join('\u0000')
    .normalize('NFKC')
    .toLocaleLowerCase('ja')
}

export function searchLanguages(query: string, catalog: LanguageCatalog): ListedLanguage[] {
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase('ja')
  if (!needle) return [...catalog.listed]
  return catalog.listed.filter((language) => searchableText(language).includes(needle))
}

export function summarizePairCapability(
  source: KnownLanguageId,
  target: KnownLanguageId,
  catalog: LanguageCatalog
): { readonly available: boolean; readonly label: string; readonly modes: readonly LanguageMode[] } {
  const directions = catalog.capabilities.filter(
    (row) => row.source === source && row.target === target && exactDirections(source, target, row.mode, row.path, catalog)
  )
  const modes = [...new Set(directions.map((row) => row.mode))]
  const business =
    directions.length > 0 &&
    directions.every((row) => {
      const pair = exactDirections(source, target, row.mode, row.path, catalog)
      return pair?.every((item) => item.status === 'business_verified') === true
    })
  return {
    available: directions.length > 0,
    label: business ? '✓ ビジネス品質確認済み' : directions.length > 0 ? '利用可能' : '現在利用できません',
    modes
  }
}

export function headerLanguageOptions(
  profile: LanguageProfileV1,
  catalog: LanguageCatalog,
  activePins: readonly KnownLanguageId[]
): Array<ListedLanguage & { readonly pinned: boolean }> {
  const visible = new Set([
    ...profile.enabledLanguages.filter(
      (id) => id === profile.primaryLanguage || hasAnyBidirectionalAvailable(profile.primaryLanguage, id, catalog)
    ),
    ...activePins
  ])
  return catalog.listed
    .filter((language) => visible.has(language.id))
    .map((language) => ({ ...language, pinned: activePins.includes(language.id) && !profile.enabledLanguages.includes(language.id) }))
}

export function createRunnableSelection(
  pair: LanguagePair,
  mode: LanguageMode,
  path: LanguagePath,
  catalog: LanguageCatalog
): RunnableCapabilitySelection {
  if (pair.myLanguage === pair.meetingLanguage) throw new Error('same_language')
  const directions = exactDirections(pair.myLanguage, pair.meetingLanguage, mode, path, catalog)
  if (!directions) throw new Error('capability_unavailable')
  const directionalCapabilityIds = [directions[0].id, directions[1].id] as const
  return {
    catalog: catalog.identity,
    pair,
    mode,
    displayPath: path,
    applications: {
      local: path === 'local' ? { kind: 'required', directionalCapabilityIds } : { kind: 'not_required' },
      cloud:
        path === 'direct' || path === 'relay'
          ? { kind: 'required', path, directionalCapabilityIds }
          : { kind: 'not_required' }
    },
    [runnableCapability]: true
  }
}

/**
 * Builds the exact local/cloud application join for one immutable runtime
 * selection. Each application is independently proven by its own directional
 * capability IDs; displayPath is never used as a substitute for that evidence.
 */
export function createApplicationSelection(
  pair: LanguagePair,
  mode: LanguageMode,
  displayPath: LanguagePath,
  required: { readonly local: boolean; readonly cloud: false | 'direct' | 'relay' },
  catalog: LanguageCatalog
): RunnableCapabilitySelection {
  if (pair.myLanguage === pair.meetingLanguage) throw new Error('same_language')
  const localDirections = required.local
    ? exactDirections(pair.myLanguage, pair.meetingLanguage, mode, 'local', catalog)
    : null
  const cloudDirections = required.cloud
    ? exactDirections(pair.myLanguage, pair.meetingLanguage, mode, required.cloud, catalog)
    : null
  if (required.local && !localDirections) throw new Error('local_capability_unavailable')
  if (required.cloud && !cloudDirections) throw new Error('cloud_capability_unavailable')
  if (!required.local && !required.cloud) throw new Error('application_required')
  return {
    catalog: catalog.identity,
    pair,
    mode,
    displayPath,
    applications: {
      local: localDirections
        ? { kind: 'required', directionalCapabilityIds: [localDirections[0].id, localDirections[1].id] }
        : { kind: 'not_required' },
      cloud: cloudDirections && required.cloud
        ? {
            kind: 'required',
            path: required.cloud,
            directionalCapabilityIds: [cloudDirections[0].id, cloudDirections[1].id]
          }
        : { kind: 'not_required' }
    },
    [runnableCapability]: true
  }
}
