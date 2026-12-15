import { LANGUAGES } from './protocol'
import type { Lang } from '../types'

export interface Profile { name: string; spoken: Lang; reading: Lang }
export interface Participant extends Profile { id: string; host: boolean; approved: boolean; online: boolean; speaking: boolean }
export interface RoomSegment { id: string; participantId: string; name: string; lang: Lang; text: string; translations: Partial<Record<Lang, string>>; targets: Lang[]; pending?: Lang[]; final: boolean; at: number; failed?: boolean }
export interface RoomState { id: string; self: string; expiresAt: number; participants: Participant[]; segments: RoomSegment[]; invite?: string; audioSeconds: number; maxAudioSeconds: number }
export type RoomCommand =
 | { type: 'profile'; profile: Profile }
 | { type: 'approve' | 'remove'; participantId: string }
 | { type: 'start' | 'finish' | 'cancel' | 'end' | 'leave' | 'rotate' }
 | { type: 'audio'; pcm: string }
export type RoomEvent =
 | { type: 'state'; state: RoomState }
 | { type: 'segment'; segment: RoomSegment }
 | { type: 'ready' | 'stopped' }
 | { type: 'ended'; reason: string }
 | { type: 'error'; message: string }
 | { type: 'voice'; participantId: string; pcm: string }
export function parseProfile(value: unknown): Profile {
 const p = value as Profile | null
 if (!p || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 40 || !LANGUAGES.includes(p.spoken as never) || !LANGUAGES.includes(p.reading as never)) throw new Error('invalid-profile')
 return { name: p.name.trim(), spoken: p.spoken, reading: p.reading }
}
export function parseRoomCommand(value: unknown): RoomCommand {
 const c = value as RoomCommand | null
 if (!c || typeof c !== 'object') throw new Error('invalid-command')
 if (c.type === 'profile') return { type: c.type, profile: parseProfile(c.profile) }
 if (['start','finish','cancel','end','leave','rotate'].includes(c.type)) return { type: c.type } as RoomCommand
 if ((c.type === 'approve' || c.type === 'remove') && typeof c.participantId === 'string' && /^[a-f0-9-]{36}$/.test(c.participantId)) return { type: c.type, participantId: c.participantId }
 if (c.type === 'audio' && typeof c.pcm === 'string' && c.pcm.length > 0 && c.pcm.length <= 12800 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(c.pcm)) return { type: c.type, pcm: c.pcm }
 throw new Error('invalid-command')
}
