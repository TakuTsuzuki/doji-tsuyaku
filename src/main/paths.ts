import { join } from 'node:path'

/**
 * アプリ資産(vendor/, data/)のルート解決。
 * 開発時: プロジェクトルート。パッケージ時: Resources/(electron-builderのextraResources)。
 * asar内のバイナリは実行できないため、ネイティブ資産は必ずResources直下に展開する。
 */
export const appRoot: string = __dirname.includes('app.asar')
  ? join(__dirname, '../../..') // Resources/app.asar/out/main → Resources/
  : join(__dirname, '../..') // out/main → プロジェクトルート
