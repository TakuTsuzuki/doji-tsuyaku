import type { Lang } from '@shared/types'
import type { Llm } from '../llm'
import type { TranslateRequest, Translator } from './Translator'

const LANG_NAME: Record<Lang, string> = {
  en: 'English',
  ja: '日本語',
  zh: '中文(简体)',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português do Brasil',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
  ar: 'العربية'
}

const subtitleSystem = (target: Lang): string => `あなたは同時通訳者です。与えられた会議の文脈を踏まえ、発話(言語不問)を自然で簡潔な${LANG_NAME[target]}に訳してください。
- 訳す範囲はutteranceだけ。contextの前後の発話は語義・指示語の判断にだけ使い、訳に加えない
- 数値、単位、否定、条件、訂正を省略せず、未完の内容を推測で補わない
- 用語集がある場合は必ずその訳語を使う
- 一度使った訳語は以後も統一する
- 発話が既に${LANG_NAME[target]}の場合はそのまま整形して返す
- **訳文のみを出力**。解説・前置き・注記・原文の繰り返し・思考過程を一切含めない
- 原文が断片でも自然な訳を1つだけ出す
- 出力言語は指定された${LANG_NAME[target]}のみとし、他言語を混ぜない`

const speakSystem = (target: Lang): string => `You are the user's voice in a live meeting. Rewrite their spoken message into natural, concise spoken ${LANG_NAME[target]} that fits the flow of the meeting.
- You may summarize rambling or repetition; lead with the conclusion
- Match the user's style shown in the examples
- Output only the ${LANG_NAME[target]} to be spoken aloud`

/** LLM(OpenAI互換API: OpenAI本家/Apple FMアダプタ)によるストリーミング翻訳/Rewriter(日英中) */
export class LlmTranslator implements Translator {
  readonly name: string

  constructor(private llm: Llm) {
    this.name = llm.label
  }

  async *translateStream(req: TranslateRequest): AsyncIterable<string> {
    req.signal?.throwIfAborted()
    const system = req.mode === 'subtitle' ? subtitleSystem(req.targetLang) : speakSystem(req.targetLang)
    const examples =
      req.styleExamples
        ?.map((e) => `SOURCE: ${e.source}\nTARGET: ${e.target}`)
        .join('\n\n') ?? ''

    const stream = await this.llm.client.chat.completions.create({
      model: this.llm.fastModel,
      stream: true,
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: [
            req.context && `<context>\n${req.context}\n</context>`,
            examples && `<style_examples>\n${examples}\n</style_examples>`,
            `<utterance>\n${req.text}\n</utterance>`
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ]
    }, { signal: req.signal })

    for await (const chunk of stream) {
      req.signal?.throwIfAborted()
      const delta = chunk.choices[0]?.delta?.content
      if (delta) yield delta
    }
  }
}
