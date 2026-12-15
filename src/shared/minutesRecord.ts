export interface LinkedEvent {
  eventId: string
  title: string
  calendar: string
}

export type MinutesConfirmChoice =
  | { kind: 'link'; eventId: string; title: string; calendar: string }
  | { kind: 'new' }
  | { kind: 'none' }

export interface MinutesConfirmRequest {
  stamp: string
  title: string
  choice: MinutesConfirmChoice
}

export type MinutesConfirmResult =
  | { ok: true; confirmedAt: string; linkedEvent: LinkedEvent | null }
  | { ok: false; reason: 'invalid' | 'calendar_failed'; message?: string }
