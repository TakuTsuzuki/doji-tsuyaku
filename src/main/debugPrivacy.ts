/**
 * S9-6/S47: 配布アプリの読み取り専用デバッグは内容を扱わない。
 * 本文の代わりにレベル・文字数・例外クラスだけを残す。
 */

export function contentFreeRendererConsoleLine(details: {
  level: string
  message: string
}): string | null {
  if (!details.message.startsWith('[dbg]') && details.level !== 'error' && details.level !== 'warning') {
    return null
  }
  const level = details.level === 'error' || details.level === 'warning' ? details.level : 'debug'
  return `[renderer:${level}] messageChars=${[...details.message].length}`
}

export function contentFreeDebugErrorClass(error: unknown): string {
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(error.name)) {
    return error.name
  }
  return 'UnknownError'
}
