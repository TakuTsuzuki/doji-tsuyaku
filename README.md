---
id: doji-tsuyaku/readme
type: index
status: draft
updated: 2026-12-15
---

# 同時通訳

Speak in your language and read the meeting in yours. The host supplies an OpenAI API key; guests join through a link or QR code without supplying one. Shared meetings need no virtual microphone or extension.

日本語・ドイツ語・英語などで話し、各自が選んだ言語で読むWeb会議です。APIキーを入れるのはホストだけ。ゲストはリンクかQRから参加します。

[実サービスの受入テスト全181項目](verification/acceptance-ja.md)に、日独英の表示例、試験の操作、合格条件、実機での測定方法をまとめています。

**Status: development preview.** Live OpenAI quality, real Windows microphone hardware, long meetings and public deployment have not been accepted yet. Do not treat screenshots or CI as proof of those conditions.

![Japanese view of a synthetic three-language meeting](verification/reading-desktop.png)

## Start

Install Node.js 24 LTS and clone this repository:

```sh
npm ci
npm run build
npm start
```

Open <http://127.0.0.1:8787>. Enter a display name, spoken language, reading language and OpenAI API key, then create a meeting. Share the link or QR, admit guests and start your microphone. Each guest can start their own microphone after admission. Enable **Hear original voices** to listen to other participants; use headphones. The host is billed by OpenAI for every participant's transcription and translations.

The local URL only works on the host computer. For remote participants, deploy a single server behind HTTPS and set `JIDO_BROWSER_ORIGIN` to its public origin. HTTPS is required for microphone access outside localhost. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

Create `.env` from [.env.example](.env.example) if needed and start with:

```sh
node --env-file=.env scripts/start.mjs
```

Never put a participant's API key in `.env`. Keys are entered in the host's browser, sent to the relay and kept only in memory. Stop the server with Ctrl-C. Restarting loses active sessions and meetings.

The individual interpreter, writing and minutes tools remain available at `/?solo=1`. The optional [Meet extension](extension/README.md) applies to that mode. It is not required for shared rooms; real Meet interoperability remains unverified.

## What participants see

The timestamp, speaker, subtitle and original share a row when space allows. Longer text wraps without truncation. Clear **Original** to hide the second text once a translation is available. Scroll up to read earlier turns and select **↓ Latest** to resume following the conversation. On narrow screens, **People & settings** opens the language, participant and invite controls.

When a newly translated turn is taller than the conversation pane, the view pauses at its first line. New speech can still arrive. Scroll to the bottom or select **↓ Latest** to resume. [Desktop example](verification/long-turn-1366.png) · [Narrow screen](verification/long-turn-390.png)

**Draft** marks an early translation. Punctuation and longer clauses trigger previews. Without punctuation the relay uses a length fallback (48 UTF-16 units for CJK text, 120 otherwise), preferring a nearby space. The recognizer may correct the words or numbers. The next clause from the same microphone can also change the meaning of the previous streamed turn. These updates replace the translation in its original row, including when original voice playback is off.

A recognition update crossing 12,000 units keeps the microphone open. The relay splits large translation inputs into windows of at most 640 units, reuses unchanged translations and includes up to 160 units on each side as context. Pause detection and the length fallback are heuristics. Verify critical numbers and negations against the original.

[Desktop before](verification/reading-before.png) · [Desktop after](verification/reading-desktop.png) · [Mobile layout](verification/reading-mobile.png)

| Speaker | Japanese reader | German reader | English reader |
|---|---|---|---|
| Japanese | Japanese original | German translation + original | English translation + original |
| German | Japanese translation + original | German original | English translation + original |
| English | Japanese translation + original | German translation + original | English original |

Spoken and reading languages are independent. Japanese, English, German, Chinese and Korean are selectable. Core room controls are localized for Japanese, German and English; other UI languages use English. Each revision is shared by readers of the same language. Drafts and subsequent corrections can increase the host’s API costs. There is no provider call for a reader using the spoken language.

Participants joining later or switching reading language may see earlier turns only in the original. New turns use the selected reading language. Failed translations are marked. The room retains up to 200 recent turns and 200,000 characters across originals and translations; older turns are removed. Download before ending if you need this recent transcript. There is no complete meeting archive in shared mode.

## Architecture and ownership

The protocol owners are [shared room types](src/shared/browser/rooms.ts), [room runtime](src/main/browser/rooms.ts) and [HTTP/WS boundary](src/main/browser/server.ts).

```mermaid
flowchart LR
 H[Host browser] -->|API key over HTTPS| S[Session in relay memory]
 H -->|host session cookie: create room| R[Room]
 G[Guest browser] -->|invite fragment submitted in POST| R
 R -->|HttpOnly member cookie| G
 H -->|admit/remove/end| R
 G -->|approved mic: PCM48kHz| R
 R -->|host key only| P[OpenAI STT and translation]
 P -->|partial and final text and translations| R
 R -->|approved peers: text and PCM24kHz| H
 R -->|approved peers: text and PCM24kHz| G
```

**Boundary analysis:** a guest has one server-issued membership tied to one room, with no choice of payer or speaker ID. Host controls resolve their target inside that room. Pending guests receive no history or original audio. The host key is never serialized in room state or guest messages. Audio is relayed through this server, not peer-to-peer or end-to-end encrypted. Approved participants can access the shared transcript and original audio.

```mermaid
erDiagram
 HOST_SESSION ||--o| ROOM : funds
 ROOM ||--|{ MEMBER : owns
 MEMBER ||--o| CAPTURE : starts
 ROOM ||--o{ TURN : retains
 TURN ||--o{ TRANSLATION : has
```

**Cardinality analysis:** one active room per host session; eight memberships including the host and pending guests. Each member has at most one capture with its own UUID generation and abort signal. Newer revisions are coalesced while an earlier request runs. Repeated finals are ignored. Capture identity fences late events after cancellation.

```mermaid
stateDiagram-v2
 [*] --> Pending: invite and profile
 Pending --> Admitted: host approves
 Admitted --> Capturing: explicit microphone action
 Capturing --> Admitted: finish / cancel / disconnect
 Admitted --> Removed: host removes / participant leaves
 Pending --> Removed: host removes
 Capturing --> Removed: host removes
 Removed --> [*]
```

**Lifecycle analysis:** no pending-to-capture path. Disconnect stops capture; reconnect never starts a mic automatically. Host disconnect stops all microphones and prevents queued new translations. Already sent bounded translation requests can finish. End, logout, expiry and server stop abort the room and revoke memberships. Provider callbacks cannot restore an ended room. A server crash loses in-memory transcripts; downloaded copies remain on the participant's machine.

```mermaid
sequenceDiagram
 participant B as Speaker browser
 participant R as Room relay
 participant P as OpenAI
 B->>R: start with member cookie
 R->>R: approved + host online + limits
 R->>P: transcription with host key
 P-->>R: ready
 R-->>B: ready
 B->>R: AudioWorklet PCM
 R->>P: PCM
 P-->>R: partial clause or final transcript
 par Reading language A
 R->>P: translate
 and Reading language B
 R->>P: translate
 end
 P-->>R: translated text
 R-->>B: original + translations
 B->>R: finish after AudioWorklet flush
 R->>P: finalize remaining audio
 R-->>B: stopped
```

**Ordering and limits:** three utterance queues run concurrently; each translates its target languages concurrently. There are at most 20 queued/running turns and 12 active translation requests for the five selectable languages. Finalization waits up to 15 seconds; a translation is aborted after 30 seconds. Each translation window output is bounded to the smaller of 24,000 characters or eight times the original plus 1,024. Slow WS consumers are disconnected rather than accumulating unbounded audio. Live PCM playback drops late bursts above its half-second scheduling budget.

Room spending is bounded by 60 minutes wall time, 180 aggregate microphone minutes, 60,000 finalized source characters and 240 capture starts, also capped to 10 starts per member per minute. These are usage limits, **not a currency budget**. Input pacing uses a two-second token bucket so idle time cannot accumulate a larger burst. Membership limits are enforced by the server. The host's direct OpenAI account is the only payer; this app does not hold funds or charge guests.

## HTTP and WebSocket contract

| Endpoint | Authority / behavior |
|---|---|
| `POST /api/session` | Verify host OpenAI key; issue HttpOnly session cookie. Optional deployment access key. |
| `DELETE /api/session` | Revoke host session and funded room. |
| `POST /api/rooms` | Host session + profile `{name, spoken, reading}`; create room and host membership. |
| `POST /api/rooms/join` | Invite token + profile; issue pending membership, no provider key needed. |
| `GET /api/room` | Member cookie; own state. Invite link appears only in host state. |
| `/api/room-socket` | Member cookie + exact Host/Origin. Commands validated before dispatch. |
| `/api/socket` | Existing individual-mode protocol; unavailable to guests without their own host session. |
| `/healthz` | Content-free liveness; no credentials. |

The invite is a random 256-bit token in the URL fragment, so it is absent from ordinary HTTP request URLs. It must still be treated as an invitation: recipients can forward it. Admission is required to see the meeting. The host can rotate the invitation and remove participants. Cookies use HttpOnly and SameSite=Strict, plus Secure on HTTPS. CSRF/Origin checks apply to mutating requests and WS upgrades.

Room messages are `profile`, `approve`, `remove`, `start`, `audio`, `finish`, `cancel`, `leave`, `end`, `rotate`. Events are `state`, `segment`, `voice`, `ready`, `stopped`, `error`, `ended`. The relay accepts mono PCM16 at 48kHz and relays original voice at 24kHz. A segment ID stays constant across revisions. `final` refers to speech recognition. Until recognition is final and the selected language is absent from `pending`, any displayed translation is provisional. The relay can withdraw an empty recognition via an updated state snapshot. No client-selected URLs or provider model names are accepted in room requests.

## Deploy

[Dockerfile](Dockerfile) builds a non-root Node service. [fly.toml](fly.toml) is an unexecuted example, not a deployed service.

- Use one always-on process for HTTP and WebSocket, behind HTTPS. Set `JIDO_BROWSER_ORIGIN=https://your-domain` and preserve Host and Origin.
- Set `JIDO_BROWSER_LISTEN_HOST=0.0.0.0` in a container. Set `JIDO_BROWSER_TRUST_PROXY=1` only behind your own proxy; the rightmost X-Forwarded-For entry is then authoritative.
- Do not horizontally scale this implementation: membership and the host key are in one process. Session-only sticky routing does not place different participants in the same room.
- Do not log request bodies, cookies, credentials, invite tokens or meeting content in the reverse proxy or APM.
- Deploy outside meetings. An upgrade/restart closes active sessions. To roll back, deploy the previous image; users must create new sessions.
- Set provider account usage limits. This server's bounded workload is not an exact price cap.

**Privacy:** audio, transcription and translation content pass through the relay and OpenAI. No shared-room audio/transcript is saved to disk by this app. Room references are dropped on end. The host key remains in its login session until logout, re-login, session expiry (at most eight hours), or server stop; physical zeroization of JavaScript memory is not guaranteed. Browser downloads persist independently. Individual mode has its own IndexedDB meeting history. OpenAI and your hosting provider have their own retention policies.

## Verify

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

To use installed Chrome locally, set `JIDO_TEST_BROWSER_CHANNEL=chrome` in your shell. Tests inject a synthetic provider and synthetic microphone; they still exercise actual AudioWorklet, HTTP, cookies, WebSockets, React rendering and lifecycle. Production has no synthetic-provider environment switch.

The three-language browser test covers nine speaker and reader combinations and a corrected draft. A second synthetic microphone test crosses 12,000 units and requires a subsequent audio frame and subtitle before stopping. See the [verification record](verification/release.json) for environments and results.

Required before a production-complete claim:

- Live OpenAI key, Japanese/German/English speech quality and translation latency, including simultaneous/continuous speakers.
- Physical microphone/speaker, permission rejection, sleep/reconnect and 60-minute operation on Mac Chrome and Windows Chrome/Edge.
- Public HTTPS deployment, separate physical devices/networks, invite/QR join and measured original-voice delay.
- Actual Meet/Teams/Zoom checks if the optional extension is offered for those services.

Shared rooms use `gpt-live-transcribe` with `turn_detection: null` per the [Realtime transcription guide](https://developers.openai.com/api/docs/guides/realtime-transcription). The relay sends all frames, commits after detected pauses (550 ms, or 200 ms after 10 seconds) and limits uninterrupted buffers to about 20 seconds. It waits for outstanding transcripts at microphone stop. Individual mode keeps its existing transcription settings. Live model access, timing and quality still require verification.

## Contribute

Keep changes scoped, add a regression test at the affected boundary, run the checks above and report which environments were actually tested. Do not include API keys, recordings or real meeting transcripts in issues or pull requests. Use synthetic data. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
