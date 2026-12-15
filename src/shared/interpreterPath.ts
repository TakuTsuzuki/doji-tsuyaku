/**
 * S6-14(v3)/AP-125: 通訳経路の検証(純関数)。「通訳中は AI 音声だけが相手に届く」を、既定入力の値ではなく
 * **実際に入力を読んでいるプロセス**で確かめる。観測は `audio-setup capture-readers` が持つ。
 *
 * - `raw_mic`(生声が届く): 自分以外の**通話中**プロセス(入力と出力を両方 IO 中)が物理マイクを読んでいる。
 *   会議アプリがマイクを明示選択している・既定入力の変更に追従しない・既定入力が奪われた、のどれでも起きる。
 *   出力を使わない読み手(ディクテーション、設定画面の入力メーター)は相手へ音を送らないので数えない。
 * - `no_reader`(AI 音声が届かない): 自分以外に仮想マイクを読むプロセスがいない。
 * - `ok`: 仮想マイクが読まれ、通話中の物理マイク読みが無い。
 * 漏れの方が重いので、両方あれば `raw_mic` を返す。
 */
import { uiText } from './uiLanguage'
import { meetingAppName } from './meetingApps'
import type { UiLanguage } from './types'

export { meetingAppName }

export interface CaptureReader {
  pid: number
  bundleId: string
  /** 出力も IO 中か(通話アプリの目印) */
  output: boolean
  /** 入力として使っているデバイス UID */
  inputs: string[]
}

export type InterpreterPathState = 'ok' | 'raw_mic' | 'no_reader' | 'unverified'

/**
 * 画面へ出す判定。`apps` は固定表で名前が引けたアプリだけ(raw_mic=漏らしているアプリ、ok=届け先)。
 * 観測した bundle ID などの生の文字列は載せない。
 */
export interface InterpreterPathView {
  state: InterpreterPathState
  apps: string[]
}

/** `root` とその全子孫の PID。`table` は `[pid, ppid]`(`ps -Ao pid=,ppid=`)。helper が中継プロセス越しでも除外する */
export function descendantPids(root: number, table: ReadonlyArray<readonly [number, number]>): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, ppid] of table) children.set(ppid, [...(children.get(ppid) ?? []), pid])
  const seen = new Set<number>([root])
  const queue = [root]
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      queue.push(child)
    }
  }
  return [...seen]
}

export function judgeInterpreterPath(input: {
  readers: readonly CaptureReader[]
  ninjaUID: string
  isPhysicalInput: (uid: string) => boolean
  selfPids: readonly number[]
}): InterpreterPathView {
  const self = new Set(input.selfPids)
  const others = input.readers.filter((reader) => !self.has(reader.pid))
  const names = (readers: readonly CaptureReader[]): string[] =>
    [...new Set(readers.map((reader) => meetingAppName(reader.bundleId)).filter((name): name is string => name !== null))]
  const leaking = others.filter((reader) => reader.output && reader.inputs.some((uid) => input.isPhysicalInput(uid)))
  if (leaking.length > 0) return { state: 'raw_mic', apps: names(leaking) }
  const delivered = others.filter((reader) => reader.inputs.includes(input.ninjaUID))
  if (delivered.length === 0) return { state: 'no_reader', apps: [] }
  return { state: 'ok', apps: names(delivered) }
}

/** 利用者への文(ヘッダーの理由表示)。ok は文を出さない。文言の正本はここ 1 箇所 */
export function interpreterPathText(view: InterpreterPathView, language: UiLanguage): string | null {
  if (view.state === 'unverified') return uiText(language,
    '会議アプリ側の入力は未確認です。マイクに CABLE Output を選び、相手に音が届くか確認してください。',
    'Meeting app input is unverified. Select CABLE Output as its microphone and check that the other party hears the audio.')
  if (view.state === 'raw_mic') {
    if (view.apps.length > 0) {
      return uiText(
        language,
        '「{app}」が実マイクを直接読んでいます。生声が相手に届く状態です。{app}のマイク設定を「システムと同一」にしてください。',
        '{app} is reading your real microphone directly, so your own voice can reach the other side. In {app}, set the microphone to “Same as System”.',
        { app: view.apps.join(', ') }
      )
    }
    return uiText(
      language,
      '会議アプリが実マイクを直接読んでいます。生声が相手に届く状態です。会議アプリのマイク設定を「システムと同一」にしてください。',
      'A meeting app is reading your real microphone directly, so your own voice can reach the other side. Set the meeting app’s microphone to “Same as System”.'
    )
  }
  if (view.state === 'no_reader') {
    return uiText(
      language,
      '会議アプリが仮想マイクを読んでいません。AI訳の音声は相手に届きません。会議に参加し、マイク設定を「システムと同一」にしてください。',
      'The meeting app is not reading the virtual microphone, so interpreted audio does not reach the other side. Join the meeting and set its microphone to “Same as System”.'
    )
  }
  return null
}
