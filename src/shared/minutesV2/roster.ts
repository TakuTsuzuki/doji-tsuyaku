import type { CalendarAttendee } from '../counterparts'
import { soleOtherAttendee } from '../counterparts'

/**
 * 話者名簿(MINUTES-REBUILD §3.1)。内部の話者 ID(me / S? / S1 …)を人の名前へ写す。
 * LLM へは名簿の表示名だけを渡し、`S?` などの内部 ID を本文へ出さない。
 */
export interface RosterEntry {
  /** 内部 ID */
  speaker: string
  /** 顧客向けの表示名 */
  name: string
  /** 予定・題名から推した名前か(校正画面で「推定」と示す)。人が確かめたら false */
  inferred: boolean
  source: 'calendar' | 'title' | 'email' | 'default' | 'user'
}

export interface SpeakerRoster {
  entries: RosterEntry[]
  /** 名簿に割り当てていない出席者名(多人数会議で LLM と校正画面に候補として出す) */
  candidates: string[]
}

export interface RosterCalendar {
  title?: string
  attendees?: readonly CalendarAttendee[]
}

const HONORIFIC = /(?:さん|様|さま|先生|氏|くん|君|ちゃん)$/u
const TITLE_NOISE = /^(?:mtg|meeting|mt|w|with|x|vs|打ち?合わ?せ|打合せ|ミーティング|会議|定例|面談|相談|1on1|1:1|ご挨拶|挨拶|キックオフ|call|sync|zoom|meet|teams|と|の)$/iu

/**
 * 予定の題名から人名らしい語を拾う。「MTG w 山田/佐藤さん」→ 敬称付き ['佐藤さん']、敬称なし ['山田']。
 * 敬称の有無で「相手」と「自分(または不明)」を分ける手掛かりにする。推定であり、確定は人が行う。
 */
export function namesFromTitle(title: string): { honorific: string[]; bare: string[] } {
  const tokens = title
    .normalize('NFKC')
    .replace(/[【】\[\]()（）「」『』<>]/gu, ' ')
    .split(/[\s/／・,、&＆×|｜:：]+/u)
    .map((token) => token.trim())
    .filter((token) => token && !TITLE_NOISE.test(token) && !/^\d/.test(token))
  const honorific: string[] = []
  const bare: string[] = []
  for (const token of tokens) {
    if (HONORIFIC.test(token) && Array.from(token).length <= 12) honorific.push(token)
    else if (/^[\p{Script=Han}\p{Script=Katakana}]{1,6}$/u.test(token)) bare.push(token)
  }
  return { honorific, bare }
}

function attendeeName(attendee: CalendarAttendee): { name: string; source: RosterEntry['source'] } | null {
  const name = attendee.name?.trim()
  if (name && !name.includes('@')) return { name, source: 'calendar' }
  return null
}

/**
 * 会議に出てきた話者 ID と予定から名簿を作る。
 * - 自分: 予定の自分の出席者名 → 題名の敬称なしの語(相手が敬称付きで1人に定まるときだけ)→「自分」
 * - 相手: 自分以外が1人なら相手レーン全体をその人に(1:1 の決定則)。名前は出席者名 → 題名の敬称付きの語 → 「相手」
 * - 多人数: S1/S2… は「相手1/相手2…」、出席者名は候補に回す
 */
export function buildRoster(speakers: readonly string[], calendar: RosterCalendar | null): SpeakerRoster {
  // 辞退した出席者は話者にならない(S74-8 の declined)
  const attendees = (calendar?.attendees ?? []).filter((attendee) => !attendee.declined)
  const title = namesFromTitle(calendar?.title ?? '')
  const self = attendees.find((attendee) => attendee.isCurrentUser)
  const sole = soleOtherAttendee(attendees)
  const remoteSpeakers = [...new Set(speakers.filter((speaker) => speaker !== 'me'))]
  const entries: RosterEntry[] = []
  const used = new Set<string>()

  const selfName = self && attendeeName(self)
  if (selfName) entries.push({ speaker: 'me', name: selfName.name, inferred: false, source: 'calendar' })
  else if (title.honorific.length === 1 && title.bare.length === 1) entries.push({ speaker: 'me', name: title.bare[0], inferred: true, source: 'title' })
  else entries.push({ speaker: 'me', name: '自分', inferred: false, source: 'default' })
  used.add(entries[0].name)

  if (remoteSpeakers.length === 1) {
    // 相手レーンが話者分離されていない(全部 S? か 1 ラベル)= 声の上では 1 人として扱う
    const speaker = remoteSpeakers[0]
    const soleName = sole && attendeeName(sole)
    // 自分の判定が付かず「自分以外が2人」に見える予定(S74-7 の未確認ケース)までは題名の1人を採る。推定印付き
    const others = attendees.filter((attendee) => !attendee.isCurrentUser).length
    const fromTitle = title.honorific.length === 1 && others <= 2 ? title.honorific[0] : null
    if (soleName) entries.push({ speaker, name: soleName.name, inferred: true, source: 'calendar' })
    else if (fromTitle) entries.push({ speaker, name: fromTitle, inferred: true, source: 'title' })
    else entries.push({ speaker, name: '相手', inferred: false, source: 'default' })
  } else {
    let index = 1
    for (const speaker of remoteSpeakers.sort()) {
      entries.push({ speaker, name: remoteSpeakers.length === 1 ? '相手' : `相手${index}`, inferred: false, source: 'default' })
      index += 1
    }
  }
  entries.forEach((entry) => used.add(entry.name))
  const candidates = [
    ...attendees.filter((attendee) => !attendee.isCurrentUser).flatMap((attendee) => attendeeName(attendee)?.name ?? []),
    ...title.honorific
  ].filter((name, index, all) => !used.has(name) && all.indexOf(name) === index)
  return { entries, candidates }
}

/** 内部 ID → 表示名。名簿に無い ID は内部 ID を出さず「相手」にする */
export function rosterName(roster: SpeakerRoster, speaker: string): string {
  const entry = roster.entries.find((candidate) => candidate.speaker === speaker)
  if (entry) return entry.name
  return speaker === 'me' ? '自分' : '相手'
}

/** 校正画面で名前を付け直す(人が確かめた名前は推定印を外す) */
export function renameRosterEntry(roster: SpeakerRoster, speaker: string, name: string): SpeakerRoster {
  const trimmed = name.trim()
  if (!trimmed) return roster
  return {
    ...roster,
    entries: roster.entries.map((entry) => entry.speaker === speaker ? { ...entry, name: trimmed, inferred: false, source: 'user' } : entry)
  }
}
