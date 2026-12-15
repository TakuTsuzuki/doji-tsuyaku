---
id: doji-tsuyaku/extension-readme
type: runbook
status: draft
updated: 2026-11-11
---

# Meet連携 拡張機能(試作)

> **役割**: 同時通訳の訳声を、Google Meetのマイクとして相手に届ける拡張機能の入れ方・仕組み・確認手順・未検証範囲。
> **更新条件**: 対象の会議サービス、メッセージ形式、権限、確認結果が変わるとき。

OSに仮想マイクを入れずに、ブラウザで開いたMeetへ訳声を届ける。MacとWindowsのChrome/Edgeで同じものが動く想定。

## 仕組み

| ファイル | 動く場所 | 役割 |
|---|---|---|
| `meet-main.js` | Meetのページ文脈(`world: MAIN`、`document_start`) | `getUserMedia`を差し替え、Meetへ「実マイク(下げられる)+訳声」の合成トラックを返す。映像トラックはそのまま。失敗したら元のマイクを返し、会議を壊さない |
| `meet-bridge.js` | Meet(拡張機能の隔離環境) | ページ文脈 ⇔ service worker の中継 |
| `web-bridge.js` | Web版のページ(隔離環境) | Web版 ⇔ service worker の中継 |
| `sw.js` | service worker | 両者をつなぐ。音声を保存しない。Web版のタブが全部閉じたら、Meetの原音を必ず戻す |

メッセージ: `pcm`(PCM16 24kHz mono、base64)、`duck`(原音を下げる/戻す)、`flush`、状態の`status`(Meetのタブ数・マイクに接続済みか)。
Web版は訳声の出力先に「Google Meet（拡張機能）＋自分で聞く」を出し、通訳中は`duck`で原音を下げ、終わったら戻す。

## 入れ方(開発中)

1. Chrome(またはEdge)で`chrome://extensions`を開き、「デベロッパー モード」をオンにする。
2. 「パッケージ化されていない拡張機能を読み込む」でこの`extension/`フォルダを選ぶ。
3. Web版を`http://127.0.0.1:8787`の `/?solo=1` で開いたまま、Meetのタブを開く(または開き直す。拡張機能はページの読み込み時に入る)。

対象のWeb版のoriginは`manifest.json`の`web-bridge.js`の`matches`にある(手元の`127.0.0.1:8787`・`localhost:8787`のみ)。公開サイトで使う場合は、自分が管理するoriginだけを追加する。未取得のドメインを許可しない。

## 本物のMeetでの確認手順(会議中には行わない)

1. 自分だけのMeetを作り、別の端末(スマホ等)からも同じMeetに参加して相手役にする。
2. PCのMeetで参加すると、Web版の「マイクと訳声の出力先」に「Meetのマイクに接続済み」と出る。
3. Web版で訳声の出力を「Google Meet（拡張機能）＋自分で聞く」にし、逐次通訳か同時通訳で話す。
4. 相手役の端末で、通訳中は訳声だけが聞こえ、通訳していないときは自分の声が聞こえることを確かめる。
5. Web版のタブを閉じても、相手役に自分の声が聞こえ続けることを確かめる。

## 確認済みと未確認

- 2026-11-11: Playwright同梱のChromium(Chrome for Testing)で、拡張機能を読み込んだ自動試験が合格(`tests/browser/extension.spec.ts`)。偽のMeetページ(通信を差し替えて返す。Googleへは接続しない)が受け取るマイクに、3kHzの試験音が入ること、通訳中は実マイクが1/10未満に下がること、Web版を閉じると戻ること、映像トラックが通ることを確かめた。注入を止めると試験が失敗することも確かめた。
- 未確認: **本物のGoogle Meet**での動作(Meetがマイクをiframe・Worker・別APIで取る場合は差し替えが効かない)、相手側の音質・遅延、Web版の画面から拡張機能へ訳声を流す結線の通し試験(型検査のみ)、Edge、Windows、Chromeウェブストアの審査、Teams Web・Zoom Web。
- 相手の声の取り込みは、まだ従来どおりWeb版で「タブを音声付きで共有」する。拡張機能の`tabCapture`での取り込みは次の段階。
