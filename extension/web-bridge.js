// Isolated-world bridge on the interpreter page: window.postMessage <-> extension port.
;(() => {
  const NS = 'jido-ext'
  let port = null
  const connect = () => {
    port = chrome.runtime.connect({ name: 'web' })
    port.onMessage.addListener(msg => window.postMessage({ ns: NS, dir: 'from-ext', msg }, location.origin))
    port.onDisconnect.addListener(() => { port = null })
  }
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return
    const data = event.data
    if (!data || data.ns !== NS || data.dir !== 'to-ext') return
    if (!port) connect()
    port.postMessage(data.msg)
  })
  window.postMessage({ ns: NS, dir: 'from-ext', msg: { type: 'present', version: chrome.runtime.getManifest().version } }, location.origin)
})()
