/**
 * S79: 議事録を利用者自身の AI サブスクリプション(Codex = ChatGPT / Claude)で作る連携。
 * 利用者が自分で入れてログインした CLI を子プロセスとして呼ぶだけで、資格情報には触れない。
 */

export const MINUTES_AGENTS = ['codex', 'claude'] as const
export type MinutesAgent = typeof MINUTES_AGENTS[number]

/** 会議が終わったときに自動で送る先。'off' = 送らない(端末内で作る) */
export type MinutesAgentSetting = 'off' | MinutesAgent

/** 連携ごとの同意の日時(ISO 8601)。同意した連携だけへ送る */
export type MinutesAgentConsent = Partial<Record<MinutesAgent, string>>

export function isMinutesAgent(value: unknown): value is MinutesAgent {
  return value === 'codex' || value === 'claude'
}

export function isMinutesAgentSetting(value: unknown): value is MinutesAgentSetting {
  return value === 'off' || isMinutesAgent(value)
}

export interface MinutesAgentStatus {
  agent: MinutesAgent
  /** CLI が見つかったか */
  installed: boolean
  /** CLI がログイン済みと答えたか(確かめられなかったときは null) */
  loggedIn: boolean | null
  /** 利用者向けの、使えない理由と直し方 */
  reason?: string
}

export const MINUTES_AGENT_LABEL: Record<MinutesAgent, { name: string; account: string; login: string; install: string }> = {
  codex: {
    name: 'Codex',
    account: 'ChatGPT',
    login: 'codex login',
    install: 'npm install -g @openai/codex'
  },
  claude: {
    name: 'Claude',
    account: 'Claude',
    login: 'claude auth login',
    install: 'curl -fsSL https://claude.ai/install.sh | bash'
  }
}
