// Page-world script on Meet. Replaces the microphone Meet receives with: real microphone (duckable) + translated voice.
// Meet sees an ordinary audio track; nothing is installed in the OS.
;(() => {
  const NS = 'jido-ext-meet'
  const devices = navigator.mediaDevices
  if (!devices || devices.__jidoHooked) return
  devices.__jidoHooked = true
  const original = devices.getUserMedia.bind(devices)

  let ctx = null, voiceBus = null, nextTime = 0, ducked = false
  const rawGains = new Set()
  const ensureContext = () => {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: 'interactive' })
      voiceBus = ctx.createGain()
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {})
    return ctx
  }
  const setDuck = on => {
    ducked = !!on
    if (!ctx) return
    for (const gain of rawGains) gain.gain.setTargetAtTime(ducked ? 0 : 1, ctx.currentTime, 0.02)
  }
  const playPcm = (base64, rate) => {
    if (!ctx) return // no meeting microphone yet: nothing to inject into
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1)
    if (!samples.length) return
    const buffer = ctx.createBuffer(1, samples.length, rate)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(voiceBus)
    nextTime = Math.max(nextTime, ctx.currentTime + 0.05)
    source.start(nextTime)
    nextTime += buffer.duration
  }

  devices.getUserMedia = async function (constraints) {
    const stream = await original(constraints)
    if (!constraints || !constraints.audio || !stream.getAudioTracks().length) return stream
    try {
      const context = ensureContext()
      const real = new MediaStream(stream.getAudioTracks())
      const source = context.createMediaStreamSource(real)
      const rawGain = context.createGain()
      rawGain.gain.value = ducked ? 0 : 1
      const out = context.createMediaStreamDestination()
      source.connect(rawGain).connect(out)
      voiceBus.connect(out)
      rawGains.add(rawGain)
      const track = out.stream.getAudioTracks()[0]
      const stopReal = () => {
        for (const t of real.getTracks()) t.stop()
        try { voiceBus.disconnect(out) } catch {}
        rawGains.delete(rawGain)
      }
      const stop = track.stop.bind(track)
      track.stop = () => { stop(); stopReal() }
      for (const t of real.getTracks()) t.addEventListener('ended', () => stop())
      window.postMessage({ ns: NS, dir: 'to-bridge', msg: { type: 'hooked' } }, location.origin)
      return new MediaStream([track, ...stream.getVideoTracks()])
    } catch {
      return stream // never break the meeting: fall back to the untouched microphone
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return
    const data = event.data
    if (!data || data.ns !== NS || data.dir !== 'to-main') return
    const msg = data.msg
    if (msg.type === 'pcm' && typeof msg.pcm === 'string') playPcm(msg.pcm, msg.rate || 24000)
    else if (msg.type === 'duck') setDuck(msg.on)
    else if (msg.type === 'flush') nextTime = 0
  })
})()
