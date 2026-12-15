// Relays between the interpreter page(s) and Meet tab(s). Holds no audio and stores nothing.
const web = new Set()
const meet = new Map() // port -> { hooked }

function status() {
  const tabs = [...meet.values()]
  return { type: 'status', meetTabs: tabs.length, micHooked: tabs.some(t => t.hooked) }
}
function broadcastStatus() {
  const s = status()
  for (const port of web) port.postMessage(s)
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'web') {
    web.add(port)
    port.postMessage(status())
    port.onMessage.addListener(msg => {
      if (msg?.type === 'hello') { port.postMessage(status()); return }
      if (!['pcm', 'duck', 'flush'].includes(msg?.type)) return
      for (const target of meet.keys()) target.postMessage(msg)
    })
    port.onDisconnect.addListener(() => {
      web.delete(port)
      // The interpreter went away: never leave the raw microphone muted in the meeting.
      if (web.size === 0) for (const target of meet.keys()) target.postMessage({ type: 'duck', on: false })
    })
  } else if (port.name === 'meet') {
    meet.set(port, { hooked: false })
    port.onMessage.addListener(msg => {
      if (msg?.type === 'hooked') { meet.get(port).hooked = true; broadcastStatus() }
    })
    port.onDisconnect.addListener(() => { meet.delete(port); broadcastStatus() })
    broadcastStatus()
  }
})
