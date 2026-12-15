import { supportsNativeHelpers } from '@shared/windowsAlpha'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'

export interface SwiftHelperCheck {
  helperBin: string
  helperSrc: string
  label: string
  /** テストから注入可能。productionはElectronのapp.isPackagedで判定する。 */
  isPackaged?: boolean
}

/** Finder起動とElectron test-hostのtarget asarを同じpackaged意味論へ畳む。 */
export function packagedRuntimeSemantics(appIsPackaged: boolean, moduleDirectory = __dirname): boolean {
  return appIsPackaged || moduleDirectory.includes('app.asar')
}

function electronAppIsPackaged(): boolean {
  // plain Nodeではelectronがbinary path、Electron mainではAPI objectへ解決される。
  // 差をここへ閉じ込め、helper moduleをnode環境のunit testでもimport可能に保つ。
  const electron = require('electron') as unknown
  if (typeof electron !== 'object' || electron === null || !('app' in electron)) {
    return packagedRuntimeSemantics(false)
  }
  const app = (electron as { app?: { isPackaged?: unknown } }).app
  // Electron test hostでtarget app.asarを起動する場合、host側app.isPackagedはfalseでも
  // 実行対象は配布バンドル。dev扱いでResources内へ再コンパイルしない。
  return packagedRuntimeSemantics(app?.isPackaged === true)
}

interface PackagedHelperManifest {
  schemaVersion?: unknown
  artifactId?: unknown
  sourcePath?: unknown
  sourceSha256?: unknown
  sourceShaEmbedded?: unknown
  binaryPath?: unknown
  binarySha256?: unknown
  behaviorMarkers?: unknown
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/**
 * S53-1: 署名対象Resourcesでは「実行可能ファイルがある」だけでは不十分。
 * build-time P23 manifestが指すexact sourceと、そのSHAを埋め込んだ署名後binaryだけを実行可能にする。
 * この関数はread-onlyで、missing/staleを修復しない(修復は署名前producerの責務)。
 */
function verifyPackagedLineage(check: SwiftHelperCheck): void {
  const manifestPath = `${check.helperBin}.build.json`
  try {
    if (!existsSync(check.helperBin) || (statSync(check.helperBin).mode & 0o111) === 0) {
      throw new Error(`binary is missing or not executable: ${check.helperBin}`)
    }
    if (!existsSync(check.helperSrc)) throw new Error(`source is missing: ${check.helperSrc}`)
    if (!existsSync(manifestPath)) throw new Error(`manifest is missing: ${manifestPath}`)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackagedHelperManifest
    if (manifest.schemaVersion !== 2 || manifest.artifactId !== check.label ||
      manifest.sourcePath !== `scripts/${check.label}.swift` ||
      manifest.binaryPath !== `vendor/bin/${check.label}` || manifest.sourceShaEmbedded !== true ||
      typeof manifest.binarySha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(manifest.binarySha256) ||
      !Array.isArray(manifest.behaviorMarkers) || manifest.behaviorMarkers.length === 0 ||
      manifest.behaviorMarkers.some((marker) => typeof marker !== 'string' || marker.length === 0)) {
      throw new Error('manifest owner/shape mismatch')
    }
    const sourceSha256 = sha256(readFileSync(check.helperSrc))
    if (manifest.sourceSha256 !== sourceSha256) throw new Error('source SHA-256 mismatch')
    const binary = readFileSync(check.helperBin)
    // codesignがMach-O bytesを正当に変えるため、pre-sign raw binary SHAはruntimeで比較しない。
    // 署名後も保存されるsource SHA埋め込み+世代markerでstaleを検出する。
    if (!binary.includes(Buffer.from(sourceSha256))) throw new Error('binary lacks embedded source SHA-256')
    for (const marker of manifest.behaviorMarkers) {
      if (!binary.includes(Buffer.from(marker as string))) {
        throw new Error(`binary lacks behavior marker: ${String(marker)}`)
      }
    }
  } catch (error) {
    throw new Error(
      `packaged ${check.label} lineage rejected: ${(error as Error).message}`
    )
  }
}

/**
 * P23/T133: 配布版consumerが実行できるのは同梱helperだけ。
 * 実行時compileは開発時の利便機能であり、顧客Macのfallbackにしない。
 */
export function swiftHelperNeedsBuild(check: SwiftHelperCheck): boolean {
  if (!supportsNativeHelpers) throw new Error('Native macOS helpers are unavailable in Windows Alpha')
  const isPackaged = check.isPackaged ?? electronAppIsPackaged()
  if (isPackaged) {
    verifyPackagedLineage(check)
    return false
  }

  return !(
    existsSync(check.helperBin) &&
    statSync(check.helperBin).mtimeMs >= statSync(check.helperSrc).mtimeMs
  )
}
