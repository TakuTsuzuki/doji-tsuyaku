/**
 * S26-5: 3カラムレイアウトの幅・スナップ純ロジック(DESIGN-UI-COCKPIT-V2 §2.2/§2.6 v2)。
 * macOS標準(メモ.app等)に合わせ、各パネルは「表示/非表示」の2状態+ツールバーの
 * トグルで切替。ドラッグ座標→状態の解決だけを担い、DOMには触れない。
 */

/** UserSettingsへ永続化するUIレイアウト状態 */
export interface UiLayout {
  sidebarWidth: number
  sidebarVisible: boolean
  rightWidth: number
  rightVisible: boolean
}

export const LAYOUT_LIMITS = {
  sidebar: { min: 180, max: 420 },
  right: { min: 240, max: 520 }
} as const

export const DEFAULT_UI_LAYOUT: UiLayout = {
  sidebarWidth: 240,
  sidebarVisible: true,
  rightWidth: 300,
  rightVisible: true
}

/** サイドバー境界のドラッグ解決: 最小幅未満へ引き切ると非表示(トグルで復帰) */
export function resolveSidebarDrag(px: number): { visible: boolean; width: number } {
  const { min, max } = LAYOUT_LIMITS.sidebar
  if (px >= min) return { visible: true, width: Math.min(px, max) }
  return { visible: false, width: DEFAULT_UI_LAYOUT.sidebarWidth }
}

/** 右パネル境界のドラッグ解決: 最小幅未満へ引き切ると非表示(トグルで復帰) */
export function resolveRightDrag(px: number): { visible: boolean; width: number } {
  const { min, max } = LAYOUT_LIMITS.right
  if (px >= min) return { visible: true, width: Math.min(px, max) }
  return { visible: false, width: DEFAULT_UI_LAYOUT.rightWidth }
}
