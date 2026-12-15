// Isolated-world bridge on Meet: extension port <-> page-world script (meet-main.js).
;(() => {
  const NS = 'jido-ext-meet'
  const port = chrome.runtime.connect({ name: 'meet' })
  port.onMessage.addListener(msg => window.postMessage({ ns: NS, dir: 'to-main', msg }, location.origin))
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return
    const data = event.data
    if (!data || data.ns !== NS || data.dir !== 'to-bridge') return
    if (data.msg?.type === 'hooked') port.postMessage({ type: 'hooked' })
  })
})()
