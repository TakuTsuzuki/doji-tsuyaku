import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { buildTurns, isBackchannel } from '@shared/minutesV2/turns'
import { buildRoster, namesFromTitle, rosterName, renameRosterEntry } from '@shared/minutesV2/roster'
import { enforceInvariants, isStateNotTask, markdownViolations, replaceInternalSpeakerIds } from '@shared/minutesV2/invariants'
import { renderComposedMinutes, renderMinutesFile, replaceName, stripSourceComments } from '@shared/minutesV2/render'
import type { ComposedMinutes } from '@shared/minutesV2/types'

// Public fixtures are fictional product meetings; no participant or meeting content is copied from recordings.
const seg = (id: string, speaker: string, startMs: number, text: string, endMs = startMs + 3_000): TranscriptSegment =>
  ({ id, speaker, lang: 'ja', text, isFinal: true, startMs, endMs })

const composed = (patch: Partial<ComposedMinutes>): ComposedMinutes => ({
  backend: 'cloud', overview: '', topics: [], decisions: [], actions: [], openQuestions: [], offTopicTurnIds: [], pendingTurnIds: [], ...patch
})

describe('MINUTES-REBUILD §3.1 ターン化', () => {
  it('相槌だけの発話を除き、同じ話者の連続発話を1ターンに連結する', () => {
    const turns = buildTurns([
      seg('r0', 'S?', 0, '製品の利用記録から使われる機能を確認しています。'),
      seg('m0', 'me', 1_000, 'うん'),
      seg('r1', 'S?', 4_000, '集計表で比較します。'),
      seg('m1', 'me', 9_000, 'なるほど。一覧表なら作れます。'),
      seg('m2', 'me', 12_000, 'はいはい。')
    ])
    expect(turns.map((t) => [t.id, t.speaker, t.segmentIds])).toEqual([
      ['T1', 'S?', ['r0', 'r1']],
      ['T2', 'me', ['m1']]
    ])
    expect(turns[0].text).toBe('製品の利用記録から使われる機能を確認しています。集計表で比較します。')
  })

  it('相槌の判定は内容のある文を落とさない', () => {
    expect(isBackchannel('はいはいはい。')).toBe(true)
    expect(isBackchannel('うん、なるほど')).toBe(true)
    expect(isBackchannel('はい、わかりました。ちょっと相談させてください')).toBe(false)
  })
})

describe('MINUTES-REBUILD §3.1 話者名簿', () => {
  it('題名「MTG w 山田/佐藤さん」から敬称付きと敬称なしを分ける', () => {
    expect(namesFromTitle('MTG w 山田/佐藤さん')).toEqual({ honorific: ['佐藤さん'], bare: ['山田'] })
  })

  it('1:1 で出席者に表示名が無くても、題名から自分と相手を推定する(合成データ)', () => {
    const roster = buildRoster(['me', 'S?'], {
      title: 'MTG w 山田/佐藤さん',
      attendees: [{ email: 'other@example.com' }, { email: 'me@example.jp', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'me')).toBe('山田')
    expect(rosterName(roster, 'S?')).toBe('佐藤さん')
    expect(roster.entries.find((e) => e.speaker === 'S?')).toMatchObject({ inferred: true, source: 'title' })
  })

  it('出席者名があればそれを使い、1:1 なら相手レーン全体をその人にする', () => {
    const roster = buildRoster(['me', 'S?'], {
      title: '定例',
      attendees: [{ name: 'Hanako Sato', email: 'e@example.com' }, { name: 'Taro Yamada', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'me')).toBe('Taro Yamada')
    expect(rosterName(roster, 'S?')).toBe('Hanako Sato')
  })

  it('予定が無ければ「自分」「相手」。内部 ID は名簿の外でも表示しない', () => {
    const roster = buildRoster(['me', 'S?'], null)
    expect(rosterName(roster, 'me')).toBe('自分')
    expect(rosterName(roster, 'S?')).toBe('相手')
    expect(rosterName(roster, 'S7')).toBe('相手')
  })

  it('話者分離された多人数は相手1/相手2、出席者名は候補に回す', () => {
    const roster = buildRoster(['me', 'S1', 'S2'], {
      title: '週次',
      attendees: [{ name: '山田' }, { name: '佐藤' }, { name: '自分', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'S1')).toBe('相手1')
    expect(rosterName(roster, 'S2')).toBe('相手2')
    expect(roster.candidates).toEqual(['山田', '佐藤'])
  })

  it('人が付け直した名前は推定印を外す', () => {
    const roster = renameRosterEntry(buildRoster(['me', 'S?'], null), 'S?', '佐藤花子')
    expect(roster.entries.find((e) => e.speaker === 'S?')).toMatchObject({ name: '佐藤花子', inferred: false, source: 'user' })
  })
})

describe('MINUTES-REBUILD §3.4 不変条件', () => {
  const turns = buildTurns([
    seg('r0', 'S?', 0, '現在、画面を共有しています。'),
    seg('m0', 'me', 5_000, 'はい、田中さんへの確認メールに佐藤さんを追加します。'),
    seg('r1', 'S?', 10_000, '製品責任者に提案を確認してもらい、結果を次回報告します。')
  ])
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 山田/佐藤さん' })

  it('本文の S? / S？ / S1 / me: を名簿の名前へ置き換える', () => {
    expect(replaceInternalSpeakerIds('S?は、製品の利用記録を使う。S？ が説明。meは同意。', roster))
      .toBe('佐藤さんは、製品の利用記録を使う。佐藤さんが説明。山田は同意。')
  })

  it('根拠コメント内の segment ID(me:g1:…)は書き換えない', () => {
    expect(replaceInternalSpeakerIds('- S?は説明した。 <!-- sources: me:g1:apple-4, remote:g1:apple-0 -->', roster))
      .toBe('- 佐藤さんは説明した。 <!-- sources: me:g1:apple-4, remote:g1:apple-0 -->')
  })

  it('状態・現在進行の文は Next Action にしない(現在進行の合成例)', () => {
    expect(isStateNotTask('現在、画面を共有しています。')).toBe(true)
    expect(isStateNotTask('検討しています')).toBe(true)
    expect(isStateNotTask('田中さんへ返信する')).toBe(false)
    expect(isStateNotTask('製品責任者へプレゼンして了承を得る')).toBe(false)
  })

  it('担当は名簿の名前か未定、期限は原文にある言い回しだけ', () => {
    const { composed: out, report } = enforceInvariants(composed({
      actions: [
        { owner: '佐藤さん', task: '現在、画面を共有しています。', deadline: '未定', turnIds: ['T1'] },
        { owner: '山田', task: '田中さんへ返信する際に佐藤さんを入れる', deadline: '来週', turnIds: ['T2'] },
        { owner: '鈴木氏', task: '製品責任者へプレゼンして了承を得る', deadline: '未定', turnIds: ['T3', 'T99'] }
      ]
    }), roster, turns)
    expect(out.actions).toEqual([
      { owner: '山田', task: '田中さんへ返信する際に佐藤さんを入れる', deadline: '未定', turnIds: ['T2'] },
      { owner: '未定', task: '製品責任者へプレゼンして了承を得る', deadline: '未定', turnIds: ['T3'] }
    ])
    expect(report.droppedActions).toBe(1)
  })

  it('文書内の重複文・システム文言・長い見出し・私語の議題を落とす', () => {
    const repeated = 'S? は、製品の利用分析に集計グラフを使用することを提案した。'
    const { composed: out, report } = enforceInvariants(composed({
      overview: '利用分析と製品改善の枠組みを議論した。利用分析と製品改善の枠組みを議論した。',
      topics: [
        { title: '製品の利用分析', summary: repeated, points: [], turnIds: ['T1'] },
        { title: 'モデルの実装', summary: repeated, points: [], turnIds: ['T2'] },
        { title: '次回の製品改善の進め方について画面の使いやすさと設定項目の整理とヘルプの追加を順番に話し合いたい', summary: 'この区間は指定言語で要約できませんでした。原文は文字起こしで確認できます。', points: ['開発チームの作業分担を見直す提案がある。'], turnIds: ['T3'] },
        { title: '雑談', summary: '子どもの話。', points: [], turnIds: ['T1'] }
      ],
      offTopicTurnIds: []
    }), roster, turns)
    expect(out.topics.map((t) => t.title)).toEqual(['製品の利用分析', '開発チームの作業分担を見直す提案がある', '雑談'])
    expect(out.topics[0].summary).toBe('佐藤さんは、製品の利用分析に集計グラフを使用することを提案した。')
    expect(out.overview).toBe('利用分析と製品改善の枠組みを議論した。')
    expect(report).toMatchObject({ duplicateSentences: 2, systemTexts: 1, longHeadings: 1 })
    const cut = enforceInvariants(composed({ overview: '製品改善の進め方を確認した。また、佐藤さんは画面表示の検証について' }), roster, turns)
    expect(cut.composed.overview).toBe('製品改善の進め方を確認した。')
    const offTopic = enforceInvariants(composed({ topics: [{ title: '雑談', summary: '子どもの話。', points: [], turnIds: ['T1'] }], offTopicTurnIds: ['T1'] }), roster, turns)
    expect(offTopic.composed.topics).toEqual([])
  })
})

describe('MINUTES-REBUILD §3.4 描画', () => {
  const segments = [
    seg('remote:g1:apple-0', 'S?', 0, '製品責任者に提案を確認してもらい、結果を次回報告します。'),
    seg('me:g1:apple-0', 'me', 65_000, '新機能の試験結果を整理して共有します。')
  ]
  const turns = buildTurns(segments)
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 山田/佐藤さん' })
  const body = renderComposedMinutes(composed({
    overview: '製品改善の進め方を確認した。',
    topics: [{ title: '今後の進め方', summary: '佐藤さんが製品責任者へプレゼンし、方向性が決まり次第相談する。', points: ['山田は新機能の試験結果を共有する。'], turnIds: ['T1', 'T2'] }],
    actions: [{ owner: '佐藤さん', task: '製品責任者へプレゼンして了承を得る', deadline: '未定', turnIds: ['T1'] }]
  }), roster, turns)

  it('根拠は segment ID の sources コメントで持ち、議題に開始時刻を付ける', () => {
    expect(body).toContain('- [ ] **製品責任者へプレゼンして了承を得る**（担当: 佐藤さん / 期限: 未定） <!-- sources: remote:g1:apple-0 -->')
    expect(body).toContain('### 今後の進め方（00:00〜）')
    expect(body).toContain('<!-- sources: remote:g1:apple-0, me:g1:apple-0 -->')
    expect(body).toContain('- 山田（自分）')
  })

  it('S5-3b: 人が読む面へ渡す本文は根拠コメントを外し、文と空行の形は崩さない', () => {
    const shown = stripSourceComments(body)
    expect(shown).not.toContain('<!--')
    expect(shown).not.toContain('sources')
    expect(shown).toContain('- [ ] **製品責任者へプレゼンして了承を得る**（担当: 佐藤さん / 期限: 未定）\n')
    // 議題の根拠は独立した1行だった。行ごと消し、要点の直後に空行が1つだけ残る
    expect(shown).toContain('- 山田は新機能の試験結果を共有する。\n\n## ❓ 未解決の問い')
    expect(shown.split('\n').filter((line) => line !== line.trimEnd())).toEqual([])
    expect(stripSourceComments(shown)).toBe(shown)
    // 根拠以外の HTML コメントは利用者の文なので残す
    expect(stripSourceComments('- 本文 <!-- メモ -->')).toBe('- 本文 <!-- メモ -->')
  })

  it('保存ファイルの文字起こしも名簿の名前で、内部 ID の漏れは 0', () => {
    const file = renderMinutesFile({ stamp: 'meeting-20260101-090000', title: '2026-01-01 製品改善の進め方', startedAtMs: Date.UTC(2026, 0, 1, 0, 0), durationMin: 54, myLang: 'ja', meetingLang: 'ja', calendarTitle: 'MTG w 山田/佐藤さん' }, body, segments, roster)
    expect(file).toContain('- **[00:00] 佐藤さん**: 製品責任者に')
    expect(file).toContain('- **[01:05] 山田**: 新機能の')
    expect(markdownViolations(file)).toEqual({ internalSpeakerIds: 0, systemTexts: 0, duplicateSentences: 0, longHeadings: 0 })
  })

  it('不正な合成出力の症状は markdownViolations で数字に出る', () => {
    const legacy = ['## 📋 概要', 'S?は、試作品の展示について言及した。', 'S?は、試作品の展示について言及した。', '### 未要約の発言', 'この区間は指定言語で要約できませんでした。原文は文字起こしで確認できます。'].join('\n')
    expect(markdownViolations(legacy)).toMatchObject({ internalSpeakerIds: 2, duplicateSentences: 1, systemTexts: 2 })
  })

  it('校正画面の名前の付け直しは編集済み本文の旧名を置き換える', () => {
    expect(replaceName('担当: 佐藤さん。佐藤さんが説明。', '佐藤さん', '佐藤花子さん')).toBe('担当: 佐藤花子さん。佐藤花子さんが説明。')
  })
})
