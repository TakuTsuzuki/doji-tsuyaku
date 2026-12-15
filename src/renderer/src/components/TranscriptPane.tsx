import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Lang, ListenLang, TranscriptDisplayPreferences, TranscriptSegment } from '@shared/types'
import type { UiLanguage } from '@shared/types'
import {
  filterTranscriptSegments, groupTranscriptTurns, isNearBottom, transcriptLines, turnParagraphs,
  type TranscriptTurn, type TurnCell, type ViewLine
} from '@shared/transcriptView'
import { displaySpeakerLabel } from '@shared/speakerLabel'
import { textJoiner } from '@shared/segmentMerge'
import { translationFailureText } from '@shared/translationRetry'
import type { TranscriptState } from '../transcriptState'
import { EllipsisIcon } from './icons'
import { useUiLanguage } from '../language/UiLanguageProvider'

export type SegmentMenuPayload = { original: string; full: string }

const segmentMenuPayload = (segment: TranscriptSegment, language: UiLanguage): SegmentMenuPayload => {
  const translations = Object.values(segment.translations ?? {}).filter(Boolean)
  return {
    original: segment.text,
    full: [`${displaySpeakerLabel(segment.speaker, language)}: ${segment.text}`, ...translations].join('\n')
  }
}

const speakerLabel = (segment: { speaker: string }, t: (ja: string, en: string) => string, language: UiLanguage): string =>
  segment.speaker === 'me' ? t('🎙 自分', '🎙 Me') : displaySpeakerLabel(segment.speaker, language)

export function TranscriptPane({
  segments,
  meetingLang,
  myLang,
  listening,
  display,
  onDisplayChange,
  onPaneMenu
}: {
  segments: TranscriptSegment[]
  meetingLang: ListenLang
  myLang: Lang
  listening: boolean
  display: TranscriptDisplayPreferences
  onDisplayChange: (next: TranscriptDisplayPreferences) => void
  onPaneMenu: (segment?: SegmentMenuPayload) => void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [followBottom, setFollowBottom] = useState(true)
  const segmentsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!followBottom || !segmentsRef.current) return
    segmentsRef.current.scrollTop = segmentsRef.current.scrollHeight
  }, [segments, display, followBottom])

  const jumpToLatest = (): void => {
    const container = segmentsRef.current
    if (container) container.scrollTop = container.scrollHeight
    setFollowBottom(true)
  }

  const visibleSegments = filterTranscriptSegments(segments, display.speakers)


  return (
    <section className="pane listen">
      <div className="pane-head transcript-pane-head">
        <h2>{t('発言ログ', 'Transcript')}</h2>
        <div className="pane-head-actions">
          <button className="icon-btn" title={t('発言ログの操作(すべてコピー・書き出し・設定)', 'Transcript actions (copy, export, and settings)')} onClick={() => onPaneMenu()}>
            <EllipsisIcon />
          </button>
        </div>
      </div>
      <div className="transcript-display-controls">
        <div className="transcript-display-control">
          <span className="transcript-display-label" aria-hidden="true">{t('表示形式', 'Display')}</span>
          <div className="transcript-segments" role="group" aria-label={t('発言ログの表示形式', 'Transcript display format')}>
            {([
              ['translated_with_original', t('訳＋原文', 'Translation + original'), t('訳を先に、原文を続けて表示', 'Show the translation first, followed by the original')],
              ['original', t('原文', 'Original'), t('発話された言語のまま表示', 'Show speech in its original language')]
            ] as const).map(([format, label, title]) => (
              <button key={format} type="button" title={title} aria-pressed={display.format === format}
                className={display.format === format ? 'active' : ''}
                onClick={() => onDisplayChange({ ...display, format })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="transcript-display-control">
          <span className="transcript-display-label" aria-hidden="true">{t('発話者', 'Speakers')}</span>
          <div className="transcript-segments" role="group" aria-label={t('発言ログの発話者', 'Transcript speakers')}>
            {([
              ['both', t('両方', 'Both'), t('相手と自分の発言を表示', 'Show both participants')],
              ['remote', t('相手のみ', 'Other only'), t('相手の発言だけを表示', 'Show only the other participant')],
              ['me', t('自分のみ', 'Me only'), t('自分の発言だけを表示', 'Show only your speech')]
            ] as const).map(([speakers, label, title]) => (
              <button key={speakers} type="button" title={title} aria-pressed={display.speakers === speakers}
                className={display.speakers === speakers ? 'active' : ''}
                onClick={() => onDisplayChange({ ...display, speakers })}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div ref={segmentsRef} className="segments"
        onScroll={(event) => {
          const container = event.currentTarget
          setFollowBottom(isNearBottom(container.scrollTop, container.scrollHeight, container.clientHeight))
        }}
        onContextMenu={() => {
          if (window.getSelection()?.toString()) return
          onPaneMenu()
        }}>
        {visibleSegments.length === 0 && (
          <p className="empty" role="status" aria-live="polite">
            {segments.length > 0
              ? t('選択した発話者の発言はまだありません。', 'There is no speech from the selected participant yet.')
              : listening
                ? t('聞き取り中です。音声を検出すると文字起こしがここに表示されます。最初の認識には数秒かかることがあります。', 'Listening. Speech will appear here after it is detected; the first result may take a few seconds.')
                : t('「● 開始」で聞き取りを始めます。選択した言語で認識し、訳＋原文で表示します。', 'Press “● Start” to begin. Speech appears as translation + original by default.')}
          </p>
        )}
        {display.grouping === 'turn'
          ? groupTranscriptTurns(visibleSegments).map((turn) => (
            <TurnRow key={turn.id} turn={turn} format={display.format}
              meetingLang={meetingLang} myLang={myLang} onPaneMenu={onPaneMenu} />
          ))
          : visibleSegments.map((segment) => (
            <TranscriptRow key={segment.id} segment={segment} format={display.format}
              meetingLang={meetingLang} myLang={myLang} onPaneMenu={onPaneMenu} />
          ))}
      </div>
      {!followBottom && (
        <button className="jump-latest" onClick={jumpToLatest} title={t('最新の発言へ移動', 'Jump to latest')} aria-label={t('最新の発言へ移動', 'Jump to latest')}>↓</button>
      )}
    </section>
  )
}


/**
 * One view line as a block (utterance rows) or inline (turn paragraphs). The three
 * states (failed / pending / text) mean the same in both groupings.
 */
function LineContent({ segment, line, as: Tag }: { segment: TranscriptSegment; line: ViewLine; as: 'div' | 'span' }): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  if (line.failure && line.lang !== 'unknown') {
    // S66-2: a failed translation stays visible with its closed reason and one retry action.
    return (
      <Tag className="translation-failed" role="status" aria-label={t('訳の生成に失敗', 'Translation failed')}>
        <span>{translationFailureText(line.failure.reason, uiLanguage.language)}</span>
        <button
          type="button"
          onClick={() => void window.cockpit?.retryTranslation(segment.id, line.lang as Lang)}
        >
          {t('再試行', 'Retry')}
        </button>
      </Tag>
    )
  }
  if (line.text === null) {
    return (
      <Tag className="pending" title={t('訳を生成中…', 'Generating translation…')}>
        {t('(翻訳を生成中…)', '(Generating translation…)')}
      </Tag>
    )
  }
  return (
    <Tag lang={line.lang === 'unknown' ? undefined : line.lang} dir="auto" className={`${line.lang} ${segment.isFinal ? '' : 'partial-line'} ${line.provisional ? 'provisional-line' : ''}`}>
      {line.text}
    </Tag>
  )
}

const TranscriptRow = memo(function TranscriptRow({ segment, format, meetingLang, myLang, onPaneMenu }: {
  segment: TranscriptSegment
  format: TranscriptDisplayPreferences['format']
  meetingLang: ListenLang
  myLang: Lang
  onPaneMenu: (segment?: SegmentMenuPayload) => void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  return (
          <div className={`segment ${segment.isFinal ? 'final' : 'partial'}`}
            data-seg-id={segment.id} data-speaker={segment.speaker === 'me' ? 'me' : 'remote'}
            data-final={segment.isFinal ? '1' : '0'}
            onContextMenu={(event) => {
              if (window.getSelection()?.toString()) return
              event.stopPropagation()
              onPaneMenu(segmentMenuPayload(segment, uiLanguage.language))
            }}>
            <span className={`speaker ${segment.speaker === 'me' ? 'me' : ''}`}>
              {speakerLabel(segment, t, uiLanguage.language)}
            </span>
            <div className="seg-body">
              {transcriptLines(segment, format, { meetingLang, myLang }).map((line, index) => (
                <LineContent key={index} segment={segment} line={line} as="div" />
              ))}
            </div>
          </div>
  )
})

/** S77-1: one paragraph per turn. Each utterance stays an addressable span (menu, retry, E2E). */
function TurnParagraph({ cells, onPaneMenu }: { cells: TurnCell[]; onPaneMenu: (segment?: SegmentMenuPayload) => void }): React.JSX.Element | null {
  const uiLanguage = useUiLanguage()
  if (cells.length === 0) return null
  return (
    <div className="turn-line" dir="auto">
      {cells.map(({ segment, line }, index) => (
        <span key={segment.id} className="turn-cell" data-seg-id={segment.id} data-final={segment.isFinal ? '1' : '0'}
          onContextMenu={(event) => {
            if (window.getSelection()?.toString()) return
            event.stopPropagation()
            onPaneMenu(segmentMenuPayload(segment, uiLanguage.language))
          }}>
          {index > 0 && textJoiner(cells[index - 1].line.lang)}
          <LineContent segment={segment} line={line} as="span" />
        </span>
      ))}
    </div>
  )
}

const TurnRow = memo(function TurnRow({ turn, format, meetingLang, myLang, onPaneMenu }: {
  turn: TranscriptTurn
  format: TranscriptDisplayPreferences['format']
  meetingLang: ListenLang
  myLang: Lang
  onPaneMenu: (segment?: SegmentMenuPayload) => void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const { primary, secondary } = turnParagraphs(turn, format, { meetingLang, myLang })
  const settled = turn.segments.every((segment) => segment.isFinal)
  return (
    <div className={`segment turn ${settled ? 'final' : 'partial'}`}
      data-turn-id={turn.id} data-speaker={turn.speaker === 'me' ? 'me' : 'remote'}>
      <span className={`speaker ${turn.speaker === 'me' ? 'me' : ''}`}>
        {speakerLabel(turn, t, uiLanguage.language)}
      </span>
      <div className="seg-body">
        <TurnParagraph cells={primary} onPaneMenu={onPaneMenu} />
        <TurnParagraph cells={secondary} onPaneMenu={onPaneMenu} />
      </div>
    </div>
  )
})

export function LiveTranscriptPane({ source, history, ...props }: {
  source: TranscriptState
  history?: TranscriptSegment[]
} & Omit<Parameters<typeof TranscriptPane>[0], 'segments'>): React.JSX.Element {
  const live = useSyncExternalStore(source.subscribe, source.getSnapshot)
  return <TranscriptPane {...props} segments={history ?? live} />
}
