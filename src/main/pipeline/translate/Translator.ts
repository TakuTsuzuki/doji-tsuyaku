import type { Lang, ListenLang, TranslationUpdate } from '@shared/types'

export interface TranslateRequest {
  text: string
  /** 呼び元の発話・会議取消。待機中の要求も送信・再試行しない。 */
  signal?: AbortSignal
  /** 翻訳先言語 */
  targetLang: Lang
  /** 原文言語(既知の場合のみ。S27-8: Apple MTルーティングに使用。LLM翻訳は無視してよい) */
  sourceLang?: Lang
  /**
   * S49-6: 原文言語を断定できないが**取りうる言語が有界**なときの候補集合
   * (会議の実績言語など)。端末内の言語判定をこの集合へ限定して誤判定と
   * 未導入ペアの`not-installed`を防ぐ。`sourceLang`があるときは無視される。
   */
  sourceCandidates?: readonly ListenLang[]
  /** 同じ生成sectionのprose。短文の言語推定専用で、翻訳本文・原文根拠には使わない。 */
  languageContext?: string
  /**
   * subtitle: 字幕翻訳(逐語・正確さ優先)
   * speak: 発話代行(要約・整形してよい。styleExamples適用)
   */
  mode: 'subtitle' | 'speak'
  /** ContextStore.promptContext(maxTokens) の出力 */
  context: string
  /** mode=speak時のみ: スタイルfew-shot(原文→採用された訳のペア) */
  styleExamples?: Array<{ source: string; target: string }>
}

/** 文脈付きストリーミング翻訳の共通インターフェース(実装: openai / anthropic)。日英中対応 */
export interface Translator {
  readonly name: string
  translateStream(req: TranslateRequest): AsyncIterable<string>
}

/**
 * relayのように入力audioと同じlogical sessionから正規化済み更新がpushされる翻訳境界。
 * request/response型Translatorとは実行形が異なるため、同じinterfaceへ無理に多重化しない。
 */
export interface TranslationProvider {
  readonly name: string
  subscribe(
    lane: 'remote' | 'my',
    onUpdate: (update: TranslationUpdate) => void
  ): () => void
}
