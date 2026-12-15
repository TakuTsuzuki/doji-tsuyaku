import type WebSocket from 'ws'

export interface WsHeartbeatOptions {
  /** ping送信間隔。前回のpingにpongが無いまま次のtickが来たら死亡と判定する(検知遅延は最大2*intervalMs) */
  intervalMs: number
  /** 1回だけ呼ばれる。呼び側は既存のerror/close復旧経路へ合流させる(ここでは何も畳まない) */
  onDead: () => void
}

/**
 * S52-1: WSの「閉じずに沈黙する」故障(half-open TCP・スリープ復帰・AP切替)を
 * プロトコルping/pongで検知する。アプリ層イベントの有無は発話の有無と区別できないため、
 * 生存判定はプロトコル層だけで行う。検知のみを担い、terminate・再接続はしない
 * (復旧責務は各レーンの既存リトライ機構が持つ。CORE-0: STT/realtimeの両WSが同一部品を使う)。
 *
 * @returns detach関数。close時は自動でdetachされる。
 */
export function attachWsHeartbeat(ws: WebSocket, opts: WsHeartbeatOptions): () => void {
  let awaitingPong = false
  let done = false
  const onPong = (): void => {
    awaitingPong = false
  }
  const detach = (): void => {
    if (done) return
    done = true
    clearInterval(timer)
    ws.off('pong', onPong)
    ws.off('close', detach)
  }
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return
    if (awaitingPong) {
      detach()
      opts.onDead()
      return
    }
    awaitingPong = true
    try {
      ws.ping()
    } catch {
      // 送信すら失敗する状態は既存のerror/closeイベントに任せる
      awaitingPong = false
    }
  }, opts.intervalMs)
  ws.on('pong', onPong)
  ws.on('close', detach)
  return detach
}
