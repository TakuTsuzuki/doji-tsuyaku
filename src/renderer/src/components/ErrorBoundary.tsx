import { uiText, resolveUiLanguage } from '@shared/uiLanguage'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { UiLanguage } from '@shared/types'

/**
 * S30-12/S31-5: 描画エラーで**画面が消えるのを防ぐ**境界。
 *
 * 実地(2026-08-11)で2度起きている:
 * - LLMが議事録のactionItemsを`{task, deadline}`で返し "Objects are not valid as a React child"(S30-12)
 * - 版ズレで preload が新チャンネルを知らず `unknown channel: history:changed`(S31-5)
 *
 * どちらもReactがツリー全体をunmountし、購読ごと消える。旧来は`TTS_AUDIO`(音声再生)の
 * 購読も巻き添えになり「画面が死んだことに気づけないまま通訳だけが壊れる」最悪の形だった。
 * S33-4bで音声経路はmain所有になり、この境界は**表示専用**(UIクラッシュが音声を殺す
 * 事故クラス自体が消滅)。壊れた範囲だけを切り離して「見えて・復帰できる」ために残す。
 *
 * 最上位(main.tsx)とパネル単位の両方に置く。
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label: string; onRecover?: () => void; language?: UiLanguage },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // mainのログへ運ぶ(JIDO_DEBUG時にconsole転送される。無人の会議中でも後追いできる)
    console.error(`[dbg] ErrorBoundary(${this.props.label}): ${error.message}`, info.componentStack)
  }

  private recover = (): void => {
    if (this.props.onRecover) this.props.onRecover()
    else this.setState({ error: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    const language = this.props.language ?? resolveUiLanguage('system', document.documentElement.lang)
    const t = uiText.bind(null, language)
    return (
      <div className="panel-error">
        <p>
          ⚠︎ {t("{0}の表示でエラーが発生しました", "{0} could not be displayed.", { 0: this.props.label })}
          {this.props.onRecover ? '' : t('(通訳・字幕は動作しています)', ' (Interpretation and captions are still running.)')}
        </p>
        <p className="panel-error-detail">{t('内部詳細は診断ログに保存しました。会議内容やシステム情報はこの画面に表示しません。', 'Technical details were saved to the diagnostic log. Meeting content and system information are not shown here.')}</p>
        <button className="secondary" onClick={this.recover}>
          {this.props.onRecover ? t('再読み込み', 'Reload') : t('再表示', 'Show again')}
        </button>
      </div>
    )
  }
}
