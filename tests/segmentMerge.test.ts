import { describe, expect, it } from 'vitest'
import {
  isNoiseText,
  mergeText,
  shouldMerge,
  type MergeableSegment
} from '@shared/segmentMerge'

const segment = (overrides: Partial<MergeableSegment> = {}): MergeableSegment => ({
  id: 's1',
  speaker: 'S1',
  lang: 'en',
  text: 'hello',
  startMs: 1_000,
  endMs: 2_000,
  ...overrides
})

describe('R17 shouldMerge: 同一話者の近接した確定発話を集約', () => {
  it('同一話者・同一言語で2秒以内ならtrue', () => {
    expect(shouldMerge(segment(), segment({ id: 's2', startMs: 4_000 }))).toBe(true)
  })

  it('話者違い・言語違い・2秒超はfalse', () => {
    expect(shouldMerge(segment(), segment({ speaker: 'S2', startMs: 3_000 }))).toBe(false)
    expect(shouldMerge(segment(), segment({ lang: 'ja', startMs: 3_000 }))).toBe(false)
    expect(shouldMerge(segment(), segment({ startMs: 4_001 }))).toBe(false)
  })

  it('直前セグメントがなければfalse', () => {
    expect(shouldMerge(null, segment())).toBe(false)
  })
})

describe('R17 mergeText: 言語ごとの連結', () => {
  it('日本語は無空白で連結する', () => {
    expect(mergeText('今日は', 'いい天気です', 'ja')).toBe('今日はいい天気です')
  })

  it('英語はスペースで連結する', () => {
    expect(mergeText('How are', 'you?', 'en')).toBe('How are you?')
  })
})

/**
 * S27-12: 同語反復の幻覚フィルタ。公開用の合成入力で、短い語の反復を落とし、
 * 正常な強調を残す既存の境界を確認する。閾値の再調整や実音声品質の証拠には使わない。
 */
describe('S27-12 同語反復の検出(無音入力での幻覚)', () => {
  it('合成した過剰反復を落とす', () => {
    // 1文字のトークンが9回続く合成例。
    expect(isNoiseText('A, A, A, A, A, A, A, A, A product checklist')).toBe(true)
    // 2文字のトークンが8回続く合成例。
    expect(isNoiseText('Uh, uh, uh, uh, uh, uh, uh, uh.')).toBe(true)
  })

  it('正常な発話の反復は落とさない(下限の確認)', () => {
    expect(isNoiseText('はいはい、そうですね')).toBe(false)
    expect(isNoiseText('そうそう、それで大丈夫です')).toBe(false)
    expect(isNoiseText('Yes, yes, I agree with that.')).toBe(false)
    expect(isNoiseText('来週の金曜日に予算のレビューを行います。')).toBe(false)
    expect(isNoiseText('The quarterly budget review is scheduled for next Friday.')).toBe(false)
  })

  it('長い語の繰り返しは詠唱でなく意味のある反復として通す', () => {
    // 「本当に」を4回続けるような強調は落とさない(トークン長で区別する)
    expect(isNoiseText('really really really really important')).toBe(false)
  })

  it('境界: 3連続は通し、4連続から落とす', () => {
    expect(isNoiseText('no, no, no, yes')).toBe(false)
    expect(isNoiseText('no, no, no, no, yes')).toBe(true)
  })
})

/**
 * S43-1: 結合の上限。上限のない結合は「gap<2秒が続く限り永久成長」し
 * (whisperの強制分割直後はgap=0で必ず連鎖)、巨大文の一括翻訳が
 * リアルタイム性を損なうため、合成セグメントで時間・文字数の境界を確認する。
 */
describe('S43-1 shouldMerge: 結合セグメントの上限(時間・文字数)', () => {
  it('累積時間が上限以内なら結合し、上限を超える結合は拒否する', () => {
    const prev = segment({ startMs: 0, endMs: 14_000 })
    expect(shouldMerge(prev, segment({ id: 's2', startMs: 14_000, endMs: 14_900 }))).toBe(true)
    const grown = segment({ startMs: 0, endMs: 15_000 })
    expect(shouldMerge(grown, segment({ id: 's3', startMs: 15_000, endMs: 16_000 }))).toBe(false)
  })

  it('累積文字数が上限を超える結合は拒否する', () => {
    const prev = segment({ startMs: 0, endMs: 3_000, text: 'a'.repeat(290) })
    expect(shouldMerge(prev, segment({ id: 's2', startMs: 3_000, endMs: 3_500, text: 'short' }))).toBe(
      true
    )
    expect(
      shouldMerge(prev, segment({ id: 's3', startMs: 3_000, endMs: 3_500, text: 'b'.repeat(20) }))
    ).toBe(false)
  })

  it('強制分割直後のgap=0連鎖は上限で必ず止まる(永久成長の遮断)', () => {
    // whisperのmaxUtteranceSec=25の強制分割は utteranceStartMs=直前endMs で
    // gap=0の断片列を作る。上限がないと無限に1セグメントへ育つ
    let acc = segment({ startMs: 0, endMs: 25_000, text: 'x'.repeat(100) })
    const next = segment({ id: 'chain', startMs: 25_000, endMs: 50_000, text: 'y'.repeat(100) })
    expect(shouldMerge(acc, next)).toBe(false)
  })
})

describe('S1-2追補: 記号だけのwhisper出力はノイズ', () => {
  it('ハイフン・ダッシュ・長音符だけの行を落とす(合成した記号列)', () => {
    expect(isNoiseText('-')).toBe(true)
    expect(isNoiseText(' - ')).toBe(true)
    expect(isNoiseText('—')).toBe(true)
    expect(isNoiseText('ー')).toBe(true)
    expect(isNoiseText('...')).toBe(true)
  })

  it('ダッシュで始まる通常発話は落とさない', () => {
    expect(isNoiseText('- Hey. - Hey.')).toBe(false)
    expect(isNoiseText('-ねえ。')).toBe(false)
  })
})

/**
 * AP-152 追補: 語の少ない句読点列を合成し、並走言語の無い単一言語の
 * レーンでも雑音として扱う境界を確認する。
 */
describe('AP-152 句読点だけの書き起こしは雑音', () => {
  it.each([', , , , , , , , OK, , , ,', ', , , , , , , , ,', ',,,,,,,,,,,,,,,,,,,,,,,, an', '、、、。'])('「%s」を落とす', (text) => {
    expect(isNoiseText(text)).toBe(true)
  })

  it.each(['Hi,', 'Mm, mm, mm.', 'あ、はい。', 'Yes... no.'])('普通の発話「%s」は落とさない', (text) => {
    expect(isNoiseText(text)).toBe(false)
  })
})
