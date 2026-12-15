/** S2-4: thinkingモデル時代の<think>除去。FM/OpenAIでは実質no-opだがJSON抽出の保険に残す */
export function stripThink(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

/** S2-5: LLM応答からJSONを頑健に取り出す(コードフェンス・前置き混入に耐える) */
export function parseJsonLoose(content: string): Record<string, unknown> {
  const cleaned = stripThink(content)
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return {}
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return {}
  }
}
