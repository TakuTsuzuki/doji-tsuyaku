export interface CalendarAttendee {
  name?: string
  email?: string
  isCurrentUser?: boolean
  isOrganizer?: boolean
  /** S74-8: 表示名を連絡先から補ったとき */
  nameFrom?: 'contacts'
  /** S75: この出席者が辞退している(自分が辞退した予定には議事録の問いを出さない) */
  declined?: boolean
}

/**
 * S74-7: 自分以外の出席者がちょうど 1 人なら、その人(1:1 会議で相手レーンを決め打ちする根拠)。
 * 0 人・2 人以上・自分の判定が付かない場合は null(推定しない)。
 */
export function soleOtherAttendee(attendees: readonly CalendarAttendee[]): CalendarAttendee | null {
  const others = attendees.filter((attendee) => !attendee.isCurrentUser)
  return others.length === 1 ? others[0] : null
}

export interface Counterpart {
  id: string
  name: string
  domains: string[]
  people: Array<{ name: string; email: string }>
  glossary: Array<{ term: string; translation: string }>
  briefDefaults: { agenda?: string; myRole?: string }
}

export interface CounterpartLedger {
  counterparts: Counterpart[]
}

export interface CounterpartResolution {
  counterpart: Counterpart | null
  matchedBy: 'domain' | 'person' | null
}

const normalized = (value: string | undefined): string => value?.trim().toLocaleLowerCase() ?? ''
const emailDomain = (email: string | undefined): string => {
  const value = normalized(email)
  const at = value.lastIndexOf('@')
  return at > 0 && at < value.length - 1 ? value.slice(at + 1) : ''
}

function winner(
  attendees: readonly CalendarAttendee[],
  ledger: CounterpartLedger,
  matches: (attendee: CalendarAttendee, counterpart: Counterpart) => boolean
): Counterpart | null {
  let best: { counterpart: Counterpart; votes: number } | null = null
  for (const counterpart of ledger.counterparts) {
    const votes = attendees.reduce((count, attendee) => count + (matches(attendee, counterpart) ? 1 : 0), 0)
    if (votes > 0 && (!best || votes > best.votes)) best = { counterpart, votes }
  }
  return best?.counterpart ?? null
}

/** S74-0: calendar attendees とローカル台帳の決定的な照合。 */
export function resolveCounterpart(
  attendees: readonly CalendarAttendee[],
  ledger: CounterpartLedger
): CounterpartResolution {
  const ownDomains = new Set(attendees.filter((attendee) => attendee.isCurrentUser)
    .map((attendee) => emailDomain(attendee.email)).filter(Boolean))
  const external = attendees.filter((attendee) =>
    !attendee.isCurrentUser && !ownDomains.has(emailDomain(attendee.email)))

  const byDomain = winner(external, ledger, (attendee, counterpart) => {
    const domain = emailDomain(attendee.email)
    return domain !== '' && counterpart.domains.some((candidate) => normalized(candidate).replace(/^@/, '') === domain)
  })
  if (byDomain) return { counterpart: byDomain, matchedBy: 'domain' }

  const byPerson = winner(external, ledger, (attendee, counterpart) => {
    const name = normalized(attendee.name)
    const email = normalized(attendee.email)
    return counterpart.people.some((person) =>
      (name !== '' && normalized(person.name) === name) ||
      (email !== '' && normalized(person.email) === email))
  })
  return byPerson
    ? { counterpart: byPerson, matchedBy: 'person' }
    : { counterpart: null, matchedBy: null }
}
