/**
 * 会議に使うアプリの固定表。bundle ID(完全一致か「.」区切りの接頭辞)から、利用者に見せる名前を引く。
 * 通訳経路の表示(S6-14 v3)と、通話の始まりで議事録を取るか聞く機能(S75-3)が共有する。
 * 表に無いアプリも通話の判定には数える(名前を出さないだけ)。Google Meet などの Web 会議はブラウザの名前になる。
 */
export interface MeetingApp {
  id: string
  name: string
  bundles: readonly string[]
}

export const MEETING_APPS: readonly MeetingApp[] = [
  { id: 'zoom', name: 'Zoom', bundles: ['us.zoom.xos'] },
  { id: 'teams', name: 'Microsoft Teams', bundles: ['com.microsoft.teams2', 'com.microsoft.teams'] },
  { id: 'slack', name: 'Slack', bundles: ['com.tinyspeck.slackmacgap'] },
  { id: 'webex', name: 'Webex', bundles: ['com.cisco.webexmeetingsapp', 'Cisco-Systems.Spark'] },
  { id: 'facetime', name: 'FaceTime', bundles: ['com.apple.FaceTime'] },
  { id: 'discord', name: 'Discord', bundles: ['com.hnc.Discord'] },
  { id: 'chrome', name: 'Google Chrome', bundles: ['com.google.Chrome'] },
  { id: 'safari', name: 'Safari', bundles: ['com.apple.Safari', 'com.apple.WebKit'] },
  { id: 'edge', name: 'Microsoft Edge', bundles: ['com.microsoft.edgemac'] },
  { id: 'arc', name: 'Arc', bundles: ['company.thebrowser.Browser'] },
  { id: 'brave', name: 'Brave', bundles: ['com.brave.Browser'] },
  { id: 'firefox', name: 'Firefox', bundles: ['org.mozilla.firefox'] }
]

/**
 * S75-3: マイクと出力を同時に使っても通話ではないアプリ。音声入力(ディクテーション)と、このアプリ自身の別の導入物
 * (実行中の自分はプロセス木で除く)。Aqua Voice は 2026-09-28 に OWNER 端末で実測: マイクを取るのは本体
 * (`com.electron.aqua-voice`)ではなく同梱の AquaMacOSBridge(`aquavoice.macOSBridge`)で、出力 IO は無かった。
 */
const NOT_A_CALL_BUNDLES: readonly string[] = [
  'aquavoice.macOSBridge',
  'com.electron.aqua-voice',
  'com.takutsuzuki.jido-tsuyaku-kun',
  'com.takutsuzuki.jido-tsuyaku',
  'jp.epistra.jido-tsuyaku-kun'
]

const matches = (bundleId: string, prefix: string): boolean => bundleId === prefix || bundleId.startsWith(`${prefix}.`)

export function meetingAppFor(bundleId: string): MeetingApp | null {
  return MEETING_APPS.find((app) => app.bundles.some((prefix) => matches(bundleId, prefix))) ?? null
}

export function isNotACallApp(bundleId: string): boolean {
  return NOT_A_CALL_BUNDLES.some((prefix) => matches(bundleId, prefix))
}

export function meetingAppName(bundleId: string): string | null {
  return meetingAppFor(bundleId)?.name ?? null
}
