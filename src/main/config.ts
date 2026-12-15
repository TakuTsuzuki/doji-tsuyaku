import { MINUTES_CLOUD_BASELINE_MODEL } from '@shared/minutesModelPolicy'
import { join } from 'node:path'
import { PCM_SAMPLE_RATE } from '@shared/pcm'
import { VIRTUAL_MIC_CANDIDATES } from '@shared/virtualMic'
import { AUDIO_RETENTION_MAX_TOTAL_BYTES } from '@shared/retention'
import { appRoot } from './paths'

const projectRoot = appRoot
const virtualMicOverride = process.env.JIDO_VIRTUAL_MIC?.trim()
const e2eCloudHealthProbe =
  process.env.JIDO_E2E === '1' ? process.env.JIDO_E2E_CLOUD_HEALTH_URL?.trim() : undefined

/**
 * T132: extraResourcesのhelperからasar内JS依存を探索する起点。
 * 前提(CORE-0b): packaged時のappRootはContents/Resources、dev時はプロジェクトrootを指す。
 */
export function resolveSpeakerEmbedNodePath(assetRoot: string, packaged: boolean): string {
  return packaged
    ? join(assetRoot, 'app.asar', 'node_modules')
    : join(assetRoot, 'node_modules')
}

/**
 * モデル/プロバイダ選択・閾値の単一の集約点(不変条件「ハードコード禁止」)。
 * 根拠は docs/ARCHITECTURE.md §5(2026-08時点の選定)。
 *
 * MacローカルSTTは、正確な言語assetが導入済みならAppleの
 * SpeechAnalyzerストリーミングを優先する。whisper.cppは互換/自動言語の縮退先。
 */
export const config = {
  // S60-7: shortened deadlines are accepted only by the isolated, I/O-free UI fixture.
  meetingIdle: {
    quietMs: 5 * 60_000,
    warningMs: 3 * 60_000
  },
  // S60-10: on-device end-of-meeting check. It only opens the S60-7 warning above.
  meetingTopic: {
    intervalMs: 10 * 60_000,
    windowMs: 10 * 60_000,
    minChars: 200,
    maxSectionChars: 2_000
  },
  /** S6: 通訳AI音声注入口。JIDO_VIRTUAL_MICはE2E/実験用の最優先候補。 */
  virtualMic: {
    candidates: virtualMicOverride
      ? ([virtualMicOverride, ...VIRTUAL_MIC_CANDIDATES] as readonly string[])
      : VIRTUAL_MIC_CANDIDATES,
    selfTest: {
      /**
       * NinjaMic 16chをmonoで読み戻すとCoreAudio channel mixで約1/100へ減衰する実測
       * (S9-7/V9)に合わせる。仮想マイクのidleはデジタル無音なので0.2%で判別できる。
       */
      peakThreshold: 64,
      readyTimeoutMs: 2_000,
      listenMs: 900
    }
  },
  /**
   * S32-1: クラウドSTT=OpenAI Realtime transcription(WebSocket、partial+final)。
   * 実声A/Bベンチ(2026-08-14 ユーザー決定)でクラウドが最高品質だったため主経路にする。
   * 端末内はS62でApple SpeechAnalyzerを低遅延主経路、whisper.cppを常時可用な縮退経路とする。
   */
  openaiStt: {
    url: 'wss://api.openai.com/v1/realtime?intent=transcription',
    /** モデルは既定=低コスト/品質側の2枚。切替はJIDO_STT_CLOUD_MODEL=quality(A/B用) */
    models: { default: 'gpt-4o-mini-transcribe', quality: 'gpt-4o-transcribe' },
    modelChoice: (process.env.JIDO_STT_CLOUD_MODEL === 'quality' ? 'quality' : 'default') as
      | 'default'
      | 'quality',
    label: 'OpenAI Realtime STT (cloud)',
    /** WSオープンまでの許容時間。超過はstart失敗→whisper縮退(S32-1フェイルオープン) */
    readyTimeoutMs: 10_000,
    /**
     * S52-2: プロトコルping/pongの間隔。pong無応答が1インターバル続いたら
     * 「閉じずに沈黙するWS」(half-open TCP・サーバwedge)とみなしerror経路へ合流する
     * (検知遅延は最大2*interval。wsHeartbeat.ts参照)
     */
    heartbeatIntervalMs: 10_000
  },
  /**
   * S62: macOS 26+ SpeechAnalyzerストリーミングSTT。run中はassetを取得せず、
   * 未導入/非対応は会議開始を止めずwhisperへ縮退する。
   */
  appleStt: {
    helperSrc: join(projectRoot, 'scripts/stt-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/stt-apple'),
    label: 'Apple SpeechAnalyzer (on-device)',
    /** 製品言語→厳密なBCP-47。SpeechTranscriberに安全な自動言語モードはない。 */
    locales: {
      en: 'en-US', ja: 'ja-JP', zh: 'zh-CN', ko: 'ko-KR', es: 'es-ES', fr: 'fr-FR',
      de: 'de-DE', pt: 'pt-BR', hi: 'hi-IN', id: 'id-ID', vi: 'vi-VN', ar: 'ar-SA'
    } as const,
    readyTimeoutMs: 8_000,
    probeTimeoutMs: 5_000,
    /** 明示的なセットアップのみダウンロード可。会議開始時はダウンロードしない。 */
    assetTimeoutMs: 10 * 60_000,

  },
  /**
   * S66-4: Boost(クラウド)投入の有界化。busy状態(boost_admitting/boost_starting)は
   * UI上「クラウドボタン無効+待機カーソル」であり、無期限に待つと復帰操作が消える。
   */
  boost: {
    /** 逐次通訳の完了待ちの上限。超過は起動失敗として扱い、理由と再試行を提示する。 */
    speakIdleWaitMs: 15_000,
    /**
     * AP-97: Personal の cloud session 確立は provider 適用直後の一回きりの判定ではなく、
     * lane(STT ready・議事録 LLM)の事実が落ち着くまで待つ。超過は provider_unavailable(利用者操作で再接続)。
     */
    personalSessionSettleMs: 20_000,
    /**
     * 探索器(scripts/boost-explore.ts)の指摘: Commercial の session=starting は relay hook(ready/failed)だけが
     * 終端させ、調停器側に期限が無かった。relay 内部の operation deadline の外側に置く安全網。
     */
    sessionStartDeadlineMs: 60_000
  },
  /**
   * S61: Personal Boost入場前のprovider認証probe。
   * 2xxだけを利用可能とし、未判定や401をcloud activeにしない。
   */
  cloudHealth: {
    probeUrl: e2eCloudHealthProbe || 'https://api.openai.com/v1/models',
    probeTimeoutMs: 3_000,
    /** オンライン確認後の再検査間隔 */
    okIntervalMs: 30_000,
    /** オフライン時のリトライ(指数バックオフの底と上限) */
    failBaseMs: 2_000,
    failMaxMs: 30_000
  },
  /** S27-7: Apple Translation.framework(macOS 26+)。localモード字幕翻訳のApple優先+LLM縮退 */
  appleMt: {
    helperSrc: join(projectRoot, 'scripts/translate-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/translate-apple'),
    label: 'Apple Translation (on-device)',
    /** R23: 言語コード→Locale.Language識別子。言語追加はここだけで済ませる */
    languages: {
      en: 'en', ja: 'ja', zh: 'zh-Hans', ko: 'ko', es: 'es', fr: 'fr', de: 'de',
      pt: 'pt-BR', hi: 'hi', id: 'id', vi: 'vi', ar: 'ar'
    } as const,
    requestTimeoutMs: 10_000,
    /** S30-17: 無操作でレーンの常駐プロセスを畳む(FMと同じ作法。次の要求で再起動) */
    idleShutdownMs: 90_000
  },
  /** S31-4: 命名用抜粋。ローカル4K contextに指示と出力の余裕を残す。 */
  meetingTitle: { localSourceMaxChars: 1_800, localSampleSegments: 10 },
  /**
   * S30-1: ローカルLLM=Apple Foundation Models(Apple Intelligence, macOS 26+)。
   * 議事録・逐次整形・simul翻訳のLlm面(OpenAI互換アダプタ)。旧llama.cpp/Ollamaレーンは削除
   */
  appleFm: {
    helperSrc: join(projectRoot, 'scripts/llm-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/llm-apple'),
    label: 'Apple Intelligence (on-device)',
    /** オンデバイスFMのコンテキストは約4Kトークン。超過要求は生成前に拒否する */
    maxPromptChars: 6_000,
    /** deltaが途絶したらエラー化する無応答タイムアウト(生成中はdeltaが継続的に届く) */
    inactivityTimeoutMs: 30_000,
    /** S30-10: 呼び出し側未指定時の出力上限(暴走生成の防止) */
    defaultMaxTokens: 700,
    /**
     * S30-15: レーンのヘルパープロセスを畳むまでの無操作時間。
     * レーン分離で常駐プロセスが増えるため、使っていないレーンは終了させる
     * (議事録は5分に1回=S30-13なので、その間は畳まれている状態が正常)
     */
    idleShutdownMs: 90_000,
    temperature: 0.3
  },
  /** S27-9/S30-4: Apple AVSpeechSynthesizer TTS。導入済み最良声を使用(premium>enhanced>compact) */
  appleTts: {
    helperSrc: join(projectRoot, 'scripts/tts-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/tts-apple'),
    label: 'Apple AVSpeech (on-device)',
    /** R23: 言語コード→BCP47。言語追加はここだけで済ませる */
    locales: {
      en: 'en-US', ja: 'ja-JP', zh: 'zh-CN', ko: 'ko-KR', es: 'es-MX', fr: 'fr-FR',
      de: 'de-DE', pt: 'pt-BR', hi: 'hi-IN', id: 'id-ID', vi: 'vi-VN', ar: 'ar-001'
    } as const,
    requestTimeoutMs: 15_000,
    /** S30-17: 無操作で常駐プロセスを畳む(FM・翻訳と同じ作法) */
    idleShutdownMs: 90_000
  },
  /** S73: macOS カレンダー(EventKit)。1 コマンド = 1 短命プロセス。許可ダイアログ待ちを含むので長め */
  appleCalendar: {
    helperSrc: join(projectRoot, 'scripts/calendar-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/calendar-apple'),
    timeoutMs: 120_000
  },
  /** S74-4: Google Calendar 等の web リンクから custom protocol を開く loopback 口。 */
  noteOpener: { port: 47_832 },
  diarize: {
    enabled: true,
    modelPath: join(projectRoot, 'data/models/speaker/eres2netv2_zh.onnx'),
    helper: join(projectRoot, 'scripts/speaker-embed-helper.cjs'),
    nodePath: resolveSpeakerEmbedNodePath(projectRoot, __dirname.includes('app.asar')),
    ringSec: 15,
    marginMs: 120,
    minVoicedMs: 500,
    // T21実測(scripts/experiments/diarize-real-check.ts): 実会議録音の同一話者窓間類似度は
    // mean 0.469(重心比較の実効≈0.68)で、合成音声校正の旧値0.75では実データがほぼ全てS?化した。
    // 別話者対照はmean 0.161で分離幅は十分。0.55/0.10へ再校正(実2話者会議での再検証はT21続き)。
    similarThreshold: 0.55,
    margin: 0.1,
    emaAlpha: 0.2,
    embedTimeoutMs: 800,
    /** centroid更新可否の音質判定(int16スケールRMS/clipping率) */
    voicedFrameRms: 500,
    minWindowRms: 250,
    maxClippingRatio: 0.02
    // 既知制約: 音色が酷似した話者(同一TTSエンジンの同性voice等)は同一ラベルになり得る。
    // 実人間の声では同一/異話者の分離幅がより大きい。
  },
  /**
   * S6-10(v2)/S35-8: 会議音声の録音保存(会議フォルダ sessions/<stamp>/audio/ の3ch)。
   * maxTotalBytesは旧1GBローリングの名残で現役の消費者なし(保持上限はS35-9で別途config化)
   */
  recording: {
    /** 録音機能を提供できるか。各会議の既定値ではなく、session admission は常にOFF。 */
    available: true,
    maxTotalBytes: 1024 * 1024 * 1024, // 1GB
    chunkMs: 10 * 60_000,
    sampleRate: PCM_SAMPLE_RATE,
    /**
     * S35-4: チャンク内の正方向累積ドリフト(壁時計−音声尺)がこれを超えたら切る
     * (オフセット写像の保全。閾値未満の途絶の累積=live文間ポーズも捕捉する)
     */
    maxDriftMs: 500
  },
  /**
   * S52-14: 会議ログ(segments/audio.jsonl)追記失敗時の再試行保持バッファ上限。
   * 恒久的なディスクフルでもメモリ使用を有界に保つ(超過は古いイベントから破棄)
   */
  sessionLog: {
    maxRetryBufferBytes: 4 * 1024 * 1024
  },
  /**
   * S35-9: 会議音声の保持ポリシー。合計がこの上限を超えたら古い会議の音声だけを
   * 自動削除する(文字・翻訳・議事録は会議削除まで保持。audioProtected付き会議は対象外)。
   * 8GB≒約22時間分(3ch合計 約6MB/分)
   */
  retention: {
    maxAudioTotalBytes: AUDIO_RETENTION_MAX_TOTAL_BYTES
  },
  /**
   * S36-1(R12/R14): リアルタイムレーンへ注入する会議文脈の上限。
   * 前提(CORE-0b): 発話ごとに文脈を積むため、上限がないと1リクエストの入力
   * トークンが会議長に比例する。品質のため文脈は捨てず、古い分はダイジェストへ畳む。
   */
  context: {
    /** promptContext(maxTokens) 全体の推定トークン上限 */
    promptMaxTokens: 1200,
    /** 原文のまま残す直近の確定発言数(これより古いものはダイジェストへ) */
    verbatimRecentSegments: 12,
    /** ダイジェスト(# ここまでの要約)へ配分する上限 */
    digestMaxTokens: 400,
    /** ダイジェスト1行あたりの上限 */
    digestPerLineMaxTokens: 40,
    /** S36-2: 会議状態セクションの上限 */
    stateMaxTokens: 250,
    /** S36-2: 抽出LLMへ渡す直近発言の上限(入力側) */
    extractInputMaxTokens: 1000
  },
  /** S1-12: キャプチャ〜STT間のロスレスリング(50msフレーム換算で容量を決める) */
  journal: {
    capacityMs: 120_000,
    frameMs: 50
  },
  /**
   * S33-4a: 自分マイクのネイティブ取込セッション(audio-feed、main所有)。
   * 出力はrenderer取込時代と同じ48kHz/50msフレーム=S7-19の整数比変換と
   * S1-12の50msジャーナル前提を変えない(CORE-2: 源が変わるだけ)。
   * ECの既定はraw。Listen/meの通常AECはconfig.listen.acousticEchoのsystem-audio
   * 参照AECが所有し、JIDO_CAPTURE_EC=1は旧Apple VPIOの診断用opt-inにだけ残す。
   */
  micCapture: {
    outputRate: 48_000,
    chunkFrames: 2_400,
    /** S7-7(v3): 既定入力変更・デバイス構成変化の検知周期(rendererのdevicechange代替) */
    deviceWatchMs: 2_000,
    restartDelayMs: 1_000,
    maxRestartsPerMinute: 6,
    voiceProcessing: process.env.JIDO_CAPTURE_EC === '1'
  },
  /**
   * S6-9改2/T131: system audio tapの再起動制御。
   * 前提(CORE-0b): 短時間の通常再起動はデバイス変更へ素早く追従する一方、
   * 1分6回を超えるexitはhelper自体の継続障害とみなし、30秒cadenceへ落として
   * CPU/通知負荷を有界にする。ready後60秒の生存でのみ通常cadenceへ戻す。
   */
  systemTap: {
    restartDelayMs: 1_000,
    restartWindowMs: 60_000,
    maxRestartsPerWindow: 6,
    stormBackoffMs: 30_000,
    stableRunMs: 60_000,
    /** helper statusだけでなく、各launchで最初の完全PCM frameを要求する期限。 */
    firstFrameTimeoutMs: 10_000
  },
  /**
   * S40-1(AP-26): 取込chの健全性監視と自己修復の閾値。
   *
   * 相手ch(システム出力タップ)は**会議の自然な沈黙が正当なデジタル無音**なので、
   * マイク(S7-11の15s)と同じ窓では誤警告になる(実地2026-08-20: 誰も話していない
   * 15秒で「会議音声が届いていません」が出て、会議終了まで画面に残った)。
   * 警告窓は沈黙より長く取り、タップ再起動はさらに待ってから、回数上限付きで行う。
   */
  captureHealth: {
    remoteSilentWindowMs: 60_000,
    /** この本数の無音窓が連続したらタップを再起動する(60s × 3 = 180s) */
    remoteRepairAfterWindows: 3,
    /** 1会議あたりのタップ再起動上限(暴走で音声を落とし続けない) */
    maxRemoteRepairs: 2
  },
  listen: {
    /**
     * S64: Listen/meだけに適用するsystem-audio参照AEC。録音はrawのまま、
     * STT投入だけを処理する。helper故障時はmaxLatencyMs後にrawへexact onceで縮退する。
     */
    acousticEcho: {
      maxLatencyMs: 200,
      maxReferenceSkewMs: 250,
      referenceWaitMs: 100,
      restartDelayMs: 1_000,
      readyTimeoutMs: 1_000,
      /** 実YouTube無発話=0、同時発話=保持のA/Bから固定したme専用下限。 */
      meVadAbsMinRms: 500
    },
    /**
     * S44-1: 字幕の速報(暫定)訳。partialをデバウンス+文キャッシュで訳し、確定前に
     * 「直して直して」型の暫定訳を出す(清書=確定時の既存レーンが置換する)
     */
    provisional: {
      debounceMs: 350,
      minTailChars: 4
    },
    /** S19: 発言ログ調停の履歴窓・類似閾値・時間マージン */
    logArbiter: {
      windowMs: 30_000,
      containmentThreshold: 0.55,
      aiOutTailMs: 8_000,
      remoteActiveMs: 10_000,
      /** AI音声チャンク(ネイティブ再生への投入)を同一送出区間とみなす最大間隔 */
      aiOutMergeGapMs: 2_000
    },
    /**
     * S58-2: remote/meの独立STTでfinal到着順がずれても、同じ音声区間の同文だけを
     * me側speaker bleedとして後段除外する。PCMは一切変更しない(CORE-2)。
     */
    crossLaneEcho: {
      alignmentToleranceMs: 1_500,
      maxHistorySegments: 256,
      /** 通常のscheduler jitterと、STT投入停止によるcapture時計の断絶を分ける。 */
      audioClockDiscontinuityMs: 500,
      maxAudioClockAnchors: 256,
      maxAcousticChecks: 4,
      pcmCorrelationThreshold: 0.75,
      maxCorrelationLagMs: 500,
      correlationLagStepMs: 20,
      correlationDownsampleFactor: 8,
      minCorrelationEvidenceMs: 400,
      maxCorrelationEvidenceMs: 4_000
    },
    stt: {
      sampleRate: PCM_SAMPLE_RATE,
      /** local最大発話25s+pre-rollを、final前session死で一度だけ重複再送できる上限。 */
      failureReplayMs: 26_000,
      /**
       * LF-14/T131: 初回起動の高速再試行は5回まで。5回連続失敗後も、
       * 会議を止めず60秒cadenceで無期限に自己回復を試みる。
       * セッション確立成功で連続失敗数は0へ戻る。
       */
      retry: {
        delaysMs: [1_000, 2_000, 4_000, 8_000, 16_000] as const,
        exhaustedIntervalMs: 60_000
      }
      // 会議言語/自分の言語はUIの言語選択(ListenOptions)で指定する。認識器は Apple のみ(S62-1)
    },
    translator: {
      model: 'gpt-5.6-terra',
      /**
       * S52-4: retryable翻訳失敗(瞬断・rate limit等)の自動再試行間隔。
       * pendingTranslateへ積んだ時点で単一タイマーを張り、既存のdrain処理
       * (refreshProvidersと同じ)を呼ぶ。世代ガードで会議跨ぎの発火は遮断する
       */
      pendingRetryMs: 30_000
    }
  },
  /**
   * S30-13: リアルタイム議事録の生成ペース(ユーザー決定 2026-08-11)。
   * 発言のたびに4秒デバウンスで生成していたため、会議中ずっとオンデバイスLLMが走り
   * 端末が重くなっていた。会議序盤は材料が乏しく幻覚も出やすいので猶予を置き、
   * 以後は低頻度で更新する(即時に見たい場合はUIの「今すぐ更新」)
   */
  liveMinutes: {
    /** Listen開始からこの時間は生成しない(材料が揃うまで待つ) */
    startDelayMs: 5 * 60_000,
    /** 以後の最短更新間隔 */
    intervalMs: 5 * 60_000,
    /** 直近の確定からこの時間は生成を遅らせる(発話の途中で走らせない) */
    quietMs: 4_000,
    /** S49: 根拠抽出のtoken上限。文字上限も同時に満たし、長い1発言は根拠IDを保って分割する。 */
    sourceChunkMaxTokens: 2_000,
    /** S49-5: one deadline for local source summaries, then final editing. */
    finalTotalBudgetMs: 300_000,
    /**
     * M2(監査 2026-09-24): 停止後の cloud 議事録の全体期限。区切り(chunk)の数に比例させ、長い会議の
     * 正常な生成を切らずに、応答しない provider(BYOK の SDK 既定は600秒×再試行2回)でも必ず終端させる
     */
    finalCloudBudget: { minimumMs: 300_000, perChunkMs: 60_000 },
    finalEditPromptMaxChars: 1_800,
    /** Bound per-draft translation work; never truncate a draft to fit this limit. */
    languageRepairMaxFields: 32
  },
  /** R13: 過去会議プロファイルの注入上限(Listen翻訳文脈・Realtime通訳文脈で共用) */
  profile: {
    promptMaxTokens: 300
  },
  /**
   * 議事録・過去会議プロファイル蒸留に使う cloud model。Personal(BYOK)と Commercial(relay)で同じ1つの値
   * (CORE-1: レーン規則は edition で同一、違いは輸送だけ)。値は root 料金policy の modelQualification
   * (baseline=Terra、Sol は品質gate不合格の証拠なしに通常経路で使わない)を投影した minutesModelPolicy が正本。
   */
  llm: {
    qualityModel: MINUTES_CLOUD_BASELINE_MODEL
  },
  /** TTS(逐次通訳ローカルレーンとSpeakバー直接発話) */
  tts: {
    openai: {
      model: 'gpt-4o-mini-tts',
      voice: 'alloy'
    }
  },
  speak: {
    /** R10: フェーズごとの最大滞留時間(ウォッチドッグ)。speakingは既知TTS尺+余裕が優先 */
    phaseTimeoutMs: {
      recording: 120_000,
      translating: 30_000,
      speaking: 30_000
    },
    /** speakingで既知のTTS尺に加える再生余裕 */
    speakingGraceMs: 5_000,
    /**
     * R11-2 / T81: 経路ヘルス(会議アプリが仮想マイクを読んでいるか)の検証タイミング。
     * 逐次は区間が数秒〜数十秒なので開始時の1回で足りる。liveは1時間規模になり
     * **通訳を始めたあとに会議へ参加する**ことが現実に起きるため、区間中も検証し続ける
     */
    routeHealth: {
      /** 通訳区間の開始から最初の検証まで(会議アプリが仮想マイクを開くのを待つ) */
      firstCheckMs: 1_500,
      /** live区間中の再検証周期(S6-14 v3: 生声の漏れを数秒で見つけるため 30 s → 3 s) */
      liveRecheckMs: 3_000
    },
    /**
     * S17-9(v2): spoken-onlyバックログが直前final訳の焼き直し(n-gram containmentが
     * この値以上)なら「訳の続き」ではないため追記せず破棄する(エコー由来の連結増殖対策)
     */
    spokenBacklogDupThreshold: 0.7,
    /**
     * S8-16(v8): EpiAgent方式の入力ゲート(閉時はゼロ送出=時間軸維持)。
     * 旧SilenceGate(無音スプライス=時間軸切り詰め)は全廃。
     * thresholdRms=0はゲート無効(EpiAgent既定と同じ。サーバVADに委ねる)
     */
    live: {
      inputGate: { thresholdRms: 0, holdMs: 700 },
      /**
       * S28-1: 同時通訳マイクの音響AEC(Apple VoiceProcessingIO)。
       * S7-19(v2)のraw取込決定を上書きするopt-in。実機A/B(エコー環境での
       * S19-1 drop-echo発生数比較)で有効性を確認してから既定ONを判断する。
       * JIDO_VOICE_PROCESSING=1/0 で強制上書き可
       */
      voiceProcessing: process.env.JIDO_VOICE_PROCESSING === '1'
    },
    /** S8: 音声→音声のリアルタイム通訳(OpenAIキー設定時の既定レーン。EpiAgent参照) */
    realtime: {
      url: 'wss://api.openai.com/v1/realtime/translations',
      model: 'gpt-realtime-translate',
      /** R14: Realtime通訳へ注入する圧縮文脈の推定トークン上限 */
      contextMaxTokens: 600,
      /** 終了タップ後の残出力ドレイン: イベント途絶判定と上限 */
      drainSilenceMs: 800,
      drainMaxMs: 5000,
      /** Direct/BYOK provider session.closed completion budget (not playback duration). */
      completionTimeoutMs: 60_000,
      /** R12/R14: live中の文脈再注入の周期(変化があった時だけsession.updateを送る) */
      contextRefreshMs: 15_000,
      /**
       * S52-3: WS沈黙検知(プロトコルping/pong)の間隔。pong無応答が1インターバル続いたら
       * 死亡判定し既存のtransport終端経路へ合流する(検知遅延は最大2*interval)
       */
      heartbeatIntervalMs: 10_000,
      /** S52-3: WS open前の音声キュー上限(20msフレーム数=30秒ぶん)。超過は古い方から捨てる */
      preOpenQueueMaxFrames: 1_500
    },
    /**
     * S16: liveエンジン選択。'auto'=キー・モデルの有無で解決(既定はrealtime優先)。
     * JIDO_LIVE_ENGINE はA/B実地比較用の逃がし弁(2026-08-08: realtime APIの文中
     * 5〜9秒ストールを実測し、simulとの比較テストを可能にするため)
     */
    liveEngine: (['auto', 'simul', 'realtime'].includes(process.env.JIDO_LIVE_ENGINE ?? '')
      ? process.env.JIDO_LIVE_ENGINE
      : 'auto') as 'auto' | 'simul' | 'realtime',
    /** S16: 自前同時通訳エンジン(Apple STT→逐次LLM→ストリーミングTTS)。DESIGN-AUDIO-ENGINE-V4 §5.3 */
    simul: {
      /** S16-1: コミットポリシー(agreement-2+末尾ガード+滞留上限) */
      commit: { agreementN: 2, guardTailChars: 6, maxHoldMs: 2500, minCommitChars: 6 },
      translate: { debounceMs: 250 },
      tts: {
        provider: 'auto' as 'auto' | 'cartesia' | 'openai',
        voice: 'alloy',
        minChunkChars: 12,
        maxChunkWaitMs: 800,
        /** Cartesia Sonic WebSocket(contexts=continuation合成)。voiceIdはCartesia既定音声 */
        cartesia: {
          url: 'wss://api.cartesia.ai/tts/websocket',
          model: 'sonic-2',
          version: '2025-04-16',
          voiceId: 'a0e99841-438c-4a64-b679-ae501e7d6091'
        }
      }
    }
  },
  hotkeys: {
    pushToTalk: 'Alt+Space',
    quickCaption: 'Control+Alt+Space'
  }
}

export type AppConfig = typeof config
