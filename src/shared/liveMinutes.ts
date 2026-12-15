import type { LiveMinutes, LiveMinutesItem } from './types'

/**
 * S30-12: LLM出力(自由形式JSON)→ LiveMinutes への正規化(純関数)。
 *
 * LLMはスキーマを指示しても要素の形を守らない。実測(2026-08-11 Apple FM):
 * `actionItems` を文字列ではなく `{task, deadline}` / `{content}` のオブジェクトで返し、
 * それがそのままrendererへ渡って **React が "Objects are not valid as a React child" で
 * 例外→画面が真っ暗** になった。
 *
 * したがって型アサーション(`as string[]`)ではなく、**要素ごとに実際の型を検査して
 * 文字列へ落とす**。ここがmain→rendererの唯一の関門。
 */

/** オブジェクトから本文らしいキーを拾う優先順(LLMが使いがちな名前) */
const TEXT_KEYS = ['text', 'content', 'task', 'item', 'description', 'title', 'issue', 'question']
/** 本文に添える補足(担当・期限)。「担当: 内容(期限)」表記へ寄せる */
const OWNER_KEYS = ['owner', 'assignee', 'speaker', 'who', '担当']
const DUE_KEYS = ['deadline', 'due', 'dueDate', 'when', '期限']

function pick(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** 任意の値を表示可能な1行テキストへ。復元できなければ空文字(=呼び出し側で捨てる) */
export function toDisplayText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return value.map(toDisplayText).filter(Boolean).join(' / ')
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const body = pick(record, TEXT_KEYS)
    if (body === '') {
      // 想定外の形。表示はできるが読みにくいのでJSONのまま出さず、値だけ連結する
      const values = Object.values(record).map(toDisplayText).filter(Boolean)
      return values.join(' ')
    }
    const owner = pick(record, OWNER_KEYS)
    const due = pick(record, DUE_KEYS)
    return `${owner ? `${owner}: ` : ''}${body}${due ? `(${due})` : ''}`
  }
  return ''
}

/** 表記差を除いた議事録項目の比較キー。表示文そのものは変更しない。 */
export function canonicalMinutesText(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

function characterBigrams(text: string): Set<string> {
  const chars = Array.from(text)
  if (chars.length < 2) return new Set(chars)
  return new Set(chars.slice(0, -1).map((char, index) => `${char}${chars[index + 1]}`))
}

/** 完全一致、句読点差、短い接尾辞差、極めて近い反復だけを同一事実とみなす。 */
export function minutesTextsEquivalent(left: string, right: string): boolean {
  const a = canonicalMinutesText(left)
  const b = canonicalMinutesText(right)
  if (a === '' || b === '') return false
  if (a === b) return true

  const numbersA = a.match(/\p{N}+/gu) ?? []
  const numbersB = b.match(/\p{N}+/gu) ?? []
  if (numbersA.join('|') !== numbersB.join('|')) return false

  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  if (shorter.length >= 10 && longer.includes(shorter) && shorter.length / longer.length >= 0.8) {
    return true
  }

  if (shorter.length < 12) return false
  const gramsA = characterBigrams(a)
  const gramsB = characterBigrams(b)
  let intersection = 0
  for (const gram of gramsA) if (gramsB.has(gram)) intersection += 1
  return (2 * intersection) / (gramsA.size + gramsB.size) >= 0.96
}

/**
 * S49-7: `candidate`が`covered`の言い直し(語句がそのまま含まれ、新しい内容を足さない)か。
 *
 * 前提(CORE-0b): 「未要約の発言」通知の目的は**要約に載っていない内容が原文にある**と
 * 伝えること。同じ話者の要約済み発言へ語句ごと含まれる短い言い直しには、伝えるべき欠落が
 * 無い。実測(silent-near-end corpus): 主題を3語で繰り返した1発言が引用されないだけで、
 * 36/37発言を要約した議事録全体が「未完了」として扱われていた。
 * 語句の包含だけを見る機械的な判定で、意味の同一性や要約内容の正しさは主張しない。
 */
export function minutesTextRestates(candidate: string, covered: string): boolean {
  const inner = canonicalMinutesText(candidate)
  const outer = canonicalMinutesText(covered)
  // 極端に短い断片は偶然一致しうるので言い直しとみなさない(相づちは別途除外済み)。
  if (inner.length < 4 || inner.length >= outer.length) return false
  return outer.includes(inner)
}

function uniqueItems(values: LiveMinutesItem[], claimed: string[]): LiveMinutesItem[] {
  const unique: LiveMinutesItem[] = []
  for (const value of values) {
    if ([...claimed, ...unique.map((entry) => entry.text)]
      .some((entry) => minutesTextsEquivalent(entry, value.text))) continue
    unique.push(value)
  }
  claimed.push(...unique.map((entry) => entry.text))
  return unique
}

function toMinutesItem(value: unknown): LiveMinutesItem {
  if (typeof value === 'string') return { speaker: 'S?', text: value.trim() }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const speaker = pick(record, ['speaker', 'who', 'name', '話者'])
    const text = toDisplayText({
      ...record,
      speaker: undefined,
      who: undefined,
      name: undefined,
      話者: undefined
    })
    return { speaker: speaker || 'S?', text }
  }
  return { speaker: 'S?', text: toDisplayText(value) }
}

function toMinutesItems(value: unknown): LiveMinutesItem[] {
  if (!Array.isArray(value)) return []
  return value
    .map(toMinutesItem)
    .filter((point) => point.text !== '')
}

function toLine(value: unknown): string {
  return toDisplayText(value)
}

/** LLMの生JSONから、rendererへ渡して安全なLiveMinutesを作る。 */
export function normalizeLiveMinutes(parsed: Record<string, unknown>): LiveMinutes {
  const claimed: string[] = []
  const currentIssue = toMinutesItem(parsed.currentIssue)
  const points = toMinutesItems(parsed.points).filter((point) => {
    if (claimed.some((text) => minutesTextsEquivalent(text, point.text))) return false
    claimed.push(point.text)
    return true
  })
  return {
    currentIssue: currentIssue.text,
    ...(currentIssue.text ? { currentIssueSpeaker: currentIssue.speaker } : {}),
    overview: toLine(parsed.overview),
    points,
    decisions: uniqueItems(toMinutesItems(parsed.decisions), claimed),
    actionItems: uniqueItems(toMinutesItems(parsed.actionItems), claimed),
    openQuestions: uniqueItems(toMinutesItems(parsed.openQuestions), claimed)
  }
}
