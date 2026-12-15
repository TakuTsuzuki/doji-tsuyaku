/**
 * macOS標準(SF Symbols)に倣ったラインアイコン。絵文字の代用をやめ、
 * sidebar.left / sidebar.trailing / folder / folder.badge.plus 相当をSVGで再現する。
 * 色は currentColor(ボタンの文字色に追従)。
 */

const base = {
  width: 17,
  height: 15,
  viewBox: '0 0 17 15',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.3,
  strokeLinejoin: 'round',
  strokeLinecap: 'round'
} as const

/** sidebar.left: 左ペイン付きウィンドウ(サイドバー表示切替) */
export function SidebarLeftIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <rect x="1" y="1.5" width="15" height="12" rx="2.4" />
      <line x1="6" y1="1.5" x2="6" y2="13.5" />
      <line x1="2.8" y1="4.4" x2="4.3" y2="4.4" />
      <line x1="2.8" y1="6.6" x2="4.3" y2="6.6" />
    </svg>
  )
}

/** sidebar.trailing: 右ペイン付きウィンドウ(議事録パネル表示切替) */
export function SidebarRightIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <rect x="1" y="1.5" width="15" height="12" rx="2.4" />
      <line x1="11" y1="1.5" x2="11" y2="13.5" />
      <line x1="12.7" y1="4.4" x2="14.2" y2="4.4" />
      <line x1="12.7" y1="6.6" x2="14.2" y2="6.6" />
    </svg>
  )
}

/** folder */
export function FolderIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M1.5 4.2c0-.9.7-1.6 1.6-1.6h3l1.5 1.7h6.3c.9 0 1.6.7 1.6 1.6v5.9c0 .9-.7 1.6-1.6 1.6H3.1c-.9 0-1.6-.7-1.6-1.6V4.2z" />
    </svg>
  )
}

/** folder.badge.plus: 新規フォルダ */
export function NewFolderIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M1.5 4.2c0-.9.7-1.6 1.6-1.6h3l1.5 1.7h6.3c.9 0 1.6.7 1.6 1.6v5.9c0 .9-.7 1.6-1.6 1.6H3.1c-.9 0-1.6-.7-1.6-1.6V4.2z" />
      <line x1="8.5" y1="6.4" x2="8.5" y2="10.4" />
      <line x1="6.5" y1="8.4" x2="10.5" y2="8.4" />
    </svg>
  )
}

/** ellipsis.circle: その他の操作(オーバーフローメニュー) */
export function EllipsisIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="8.5" cy="7.5" r="6.3" />
      <circle cx="5.4" cy="7.5" r="0.4" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r="0.4" fill="currentColor" />
      <circle cx="11.6" cy="7.5" r="0.4" fill="currentColor" />
    </svg>
  )
}

/** gearshape: 設定。Unicode絵文字ではなく他のtoolbar iconと同じ線幅で描く。 */
export function SettingsIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="9" r="2.4" />
      <path d="M7.2 2.1h3.6l.5 1.9c.4.2.8.4 1.1.7l1.9-.5 1.8 3.1-1.4 1.4v1.2l1.4 1.4-1.8 3.1-1.9-.5c-.3.3-.7.5-1.1.7l-.5 1.9H7.2l-.5-1.9c-.4-.2-.8-.4-1.1-.7l-1.9.5-1.8-3.1 1.4-1.4V8.7L1.9 7.3l1.8-3.1 1.9.5c.3-.3.7-.5 1.1-.7l.5-1.9z" />
    </svg>
  )
}

/**
 * S31-1: 通訳マイク。ただのマイク(=録音一般)ではなく「話した言葉を変換して送る」
 * ことを表すため、マイク本体に双方向の変換矢印を添える。
 * Listen中は自分の声も常時書き起こされているので、このボタンが始めるのは
 * 録音ではなく**通訳**である、という意味づけをアイコンでも保つ
 */
export function InterpretMicIcon(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4.6" y="1.8" width="4.6" height="8.4" rx="2.3" />
      <path d="M2.2 8.7c0 2.6 2.1 4.7 4.7 4.7s4.7-2.1 4.7-4.7" />
      <line x1="6.9" y1="13.4" x2="6.9" y2="16.2" />
      <path d="M13.1 3.2h4M15.3 1.9l1.5 1.3-1.5 1.3" />
      <path d="M16.8 6.6h-4M14.6 5.3l-1.5 1.3 1.5 1.3" />
    </svg>
  )
}

/** 停止(録音停止・送出・中断の共通マーク)。丸みのある正方形=macOSの停止記号 */
export function StopIcon(): React.JSX.Element {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="currentColor" />
    </svg>
  )
}

/** square.and.pencil: 新しい会議(スレッド更新)。メモ.appの新規ノートと同型 */
export function ComposeIcon(): React.JSX.Element {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M12.5 6.5v5.2c0 .9-.7 1.6-1.6 1.6H3.6c-.9 0-1.6-.7-1.6-1.6V4.4c0-.9.7-1.6 1.6-1.6h5.2" />
      <path d="M13.6 1.9l1.5 1.5-6.1 6.1-2 .5.5-2 6.1-6.1z" />
    </svg>
  )
}
