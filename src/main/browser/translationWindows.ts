// Keep the tail after the most recent clause out of the preview. A period
// between digits is not a sentence boundary. Bound the wait on unpunctuated ASR.
export function preview(text: string): string {
 let end = 0
 for (const match of text.matchAll(/[。！？!?；;\n]|(?<!\d)\.(?=\s|$)|\.(?=\s)|[、，,](?!\d)/gu)) {
  const next = match.index + 1
  if (!/[、，,]/u.test(match[0]) || next - end >= 12) end = next
 }
 const tail = text.slice(end)
 const limit = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(tail) ? 48 : 120
 const boundary = end + Math.floor(tail.length / limit) * limit
 if (boundary === end) return text.slice(0, end)
 const space = text.lastIndexOf(' ', boundary - 1)
 return text.slice(0, space > boundary - 30 ? space : safeEnd(text, boundary))
}

function safeEnd(text: string, end: number): number {
 return /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end
}

export interface Window { text: string; context: string }
export interface Result extends Window { output: string }

// Most live items fit in one window. For an unusually long item only revise
// the growing tail and its neighbour, preserving the source verbatim.
export function windows(text: string, before: string, after: string): Window[] {
 const parts: Window[] = []
 let start = 0
 while (start < text.length) {
  let end = Math.min(text.length, start + 640)
  if (end < text.length) {
   const candidate = text.slice(start + 320, end)
   const stop = candidate.search(/[。！？!?；;\n]|\.(?=\s)/u)
   const space = candidate.lastIndexOf(' ')
   if (stop >= 0 || space >= 0) end = start + 321 + (stop >= 0 ? stop : space)
   else end = safeEnd(text, end)
  }
  const left = start ? text.slice(start - 160, start) : before
  const right = end < text.length ? text.slice(end, end + 160) : after
  const context = left || right ? JSON.stringify({ preceding: left, following: right }) : ''
  parts.push({ text: text.slice(start, end), context })
  start = end
 }
 return parts
}
