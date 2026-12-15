// Inherited Windows Web Audio implementation; browser-local command transport.
export type AudioEvent = {id:string; type:string; [key:string]:unknown}
const listeners=new Set<(event:AudioEvent)=>void>()
export function onAudio(listener:(event:AudioEvent)=>void):()=>void { listeners.add(listener);return ()=>{listeners.delete(listener)} }
interface Owner {
  close(): void
  write?(pcm: Uint8Array): void
  end?(): void
  setMuted?(muted: boolean): void
}
const owners = new Map<string, Owner>()
const generations = new Map<string, object>()
const emit = (
  id: string,
  type: string,
  extra: Record<string, unknown> = {}
): void => { for(const listener of listeners)listener({id,type,...extra}) }
const stop = (id: string): void => {
  generations.delete(id)
  owners.get(id)?.close()
  owners.delete(id)
}
const worklet = `class Capture extends AudioWorkletProcessor {
 constructor(options) { super(); this.size=options.processorOptions.size; this.gain=options.processorOptions.gain; this.buf=new Int16Array(this.size); this.offset=0; this.port.onmessage=()=>{if(this.offset){const tail=new Int16Array(Math.ceil(this.offset/3)*3);tail.set(this.buf.subarray(0,this.offset));this.port.postMessage(tail.buffer,[tail.buffer]);this.offset=0;}this.port.postMessage('flushed');}; }
 process(inputs) { const channels=inputs[0]; if(!channels?.length) return true;
 for(let i=0;i<channels[0].length;i++) { let sample=0; for(const ch of channels) sample+=ch[i]/channels.length;
 this.buf[this.offset++]=Math.max(-32768,Math.min(32767,Math.round(sample*this.gain*32768)));
 if(this.offset===this.size) {this.port.postMessage(this.buf.buffer,[this.buf.buffer]);this.buf=new Int16Array(this.size);this.offset=0;} } return true; }
} registerProcessor('capture',Capture);`
async function capture(
  id: string,
  command: Record<string, unknown>,
  generation: object
): Promise<void> {
  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  let node: AudioWorkletNode | null = null
  let endRequested=false
  let closed = false
  const owner: Owner = {
    close() {
      if (closed) return
      closed = true
      node?.disconnect()
      stream?.getTracks().forEach((t) => t.stop())
      if (context) void context.close()
    }
  }
  owner.end=()=>{endRequested=true;node?.port.postMessage('flush')}
  owners.set(id, owner)
  try {
    if (command.system)
      stream = await navigator.mediaDevices.getDisplayMedia({
        audio: true,
        video: {displaySurface:'browser'},
        // Tab-only capture avoids capturing our own translated output.
        systemAudio: 'exclude',
        selfBrowserSurface: 'exclude',
        monitorTypeSurfaces: 'exclude'
      } as DisplayMediaStreamOptions & Record<string,unknown> /* browser hints */)
    else {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const requested = String(command.device ?? '')
      const matches = devices.filter(
        (d) =>
          d.kind === 'audioinput' &&
          d.label === requested &&
          d.deviceId !== 'communications'
      )
      if (matches.length > 1) throw new Error('Microphone name is ambiguous')
      if (
        requested &&
        requested !== '既定のマイク' &&
        !matches.length &&
        devices.some((d) => d.label)
      )
        throw new Error('Selected microphone is unavailable')
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: matches[0] ? { exact: matches[0].deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false
        },
        video: false
      })
    }
    if (generations.get(id) !== generation) {
      stream.getTracks().forEach(track => track.stop())
      owner.close()
      return
    }
    if (
      !command.system &&
      stream.getAudioTracks().some((t) => /CABLE (Input|Output)|NinjaMic/i.test(t.label))
    )
      throw new Error('Select a physical microphone, not a virtual microphone')
    if (!stream.getAudioTracks().length)
      throw new Error('No audio track; check Windows capture permissions')
    context = new AudioContext({ sampleRate: Number(command.rate) })
    await context.audioWorklet.addModule('/audio-worklet.js')
    if (generations.get(id) !== generation) {
      owner.close()
      return
    }
    node = new AudioWorkletNode(context, 'capture', {
      processorOptions: {
        size: Number(command.chunk),
        gain: Number(command.gain ?? 1)
      }
    })
    const source = context.createMediaStreamSource(
      new MediaStream(stream.getAudioTracks())
    )
    source.connect(node)
    // Zero gain keeps the processing graph live without monitoring the captured mic.
    const mute = context.createGain()
    mute.gain.value = 0
    node.connect(mute).connect(context.destination)
    node.port.onmessage = (event) => {
      if (generations.get(id) !== generation)return
      if(event.data==='flushed'){emit(id,'captured');stop(id);return}
      emit(id, 'frame', { pcm: new Uint8Array(event.data) })
    }
    for (const track of stream.getTracks())
      track.onended = () => {
        if (generations.get(id) === generation) {
          emit(id, 'error', { message: 'Audio input disconnected' })
          stop(id)
        }
      }
    await context.resume()
    if(generations.get(id)===generation){emit(id,'ready');if(endRequested)node.port.postMessage('flush')}
  } catch (error) {
    owner.close()
    throw error
  }
}
/** Explicit user connection only: raw physical mic stays connected while translation gates its gain. */
async function relay(id: string, generation: object): Promise<void> {
  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  let gain: GainNode | null = null
  let selectedSink = ''
  let muted = false
  let closed = false
  const fail = (): void => {
    if (generations.get(id) !== generation) return
    emit(id, 'error', { message: '会議マイクが切断されました。会議アプリで物理マイクを選んでください' })
    stop(id)
  }
  const sinkChanged = (): void => {
    if (selectedSink && (context as AudioContext & { sinkId: string }).sinkId !== selectedSink) fail()
  }
  const deviceChanged = (): void => {
    void navigator.mediaDevices.enumerateDevices().then(devices => {
      if (selectedSink && !devices.some(d => d.kind === 'audiooutput' && d.deviceId === selectedSink)) fail()
    }).catch(fail)
  }
  const owner: Owner = {
    close() {
      if (closed) return
      closed = true
      stream?.getTracks().forEach(track => track.stop())
      navigator.mediaDevices.removeEventListener('devicechange', deviceChanged)
      context?.removeEventListener('sinkchange', sinkChanged)
      if (context) void context.close()
    },
    setMuted(value) { muted = value; if (gain) gain.gain.value = muted ? 0 : 1 }
  }
  owners.set(id, owner)
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }, video: false })
    // A cancelled permission prompt can still resolve with a live track.
    if (generations.get(id) !== generation) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    const track = stream.getAudioTracks()[0]
    if (!track || /CABLE (Input|Output)/i.test(track.label)) throw new Error('Windowsの既定入力に物理マイクを選んでください')
    const devices = await navigator.mediaDevices.enumerateDevices()
    if (generations.get(id) !== generation) { owner.close(); return }
    const sinks = devices.filter(d => d.kind === 'audiooutput' && /CABLE Input/i.test(d.label) && !['default', 'communications'].includes(d.deviceId))
    if (sinks.length !== 1) throw new Error('VB-CABLEのCABLE Inputを確認してください')
    context = new AudioContext()
    selectedSink = sinks[0].deviceId
    context.addEventListener('sinkchange', sinkChanged)
    navigator.mediaDevices.addEventListener('devicechange', deviceChanged)
    await (context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(selectedSink)
    if (generations.get(id) !== generation) { owner.close(); return }
    gain = context.createGain()
    gain.gain.value = muted ? 0 : 1
    context.createMediaStreamSource(stream).connect(gain).connect(context.destination)
    track.onended = fail
    await context.resume()
    if (generations.get(id) !== generation) { owner.close(); return }
    emit(id, 'ready', { microphone: track.label })
  } catch (error) { owner.close(); throw error }
}

async function authorizeDevices(id: string, generation: object): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
  try {
    if (generations.get(id) !== generation) return
    const devices = await navigator.mediaDevices.enumerateDevices()
    if (generations.get(id) === generation) emit(id, 'devices', { devices: devices.map(d => d.toJSON()) })
  } finally { stream.getTracks().forEach(track => track.stop()); stop(id) }
}

async function playback(
  id: string,
  command: Record<string, unknown>,
  generation: object
): Promise<void> {
  const context = new AudioContext({ sampleRate: Number(command.rate) })
  const resumed=context.resume()
  const sources = new Set<AudioBufferSourceNode>()
  let selectedSink: string | null = null
  const failSink = ():void => {
    if(generations.get(id)!==generation)return
    emit(id,'error',{message:'VB-CABLE output changed or disconnected'})
    stop(id)
  }
  const deviceChanged = ():void => {
    void navigator.mediaDevices.enumerateDevices().then(devices=>{
      if(selectedSink && !devices.some(device=>device.kind==='audiooutput' && device.deviceId===selectedSink))failSink()
    }).catch(failSink)
  }
  const sinkChanged = ():void => {
    if(selectedSink && (context as AudioContext & {sinkId:string}).sinkId!==selectedSink)failSink()
  }
  navigator.mediaDevices.addEventListener('devicechange',deviceChanged)
  context.addEventListener('sinkchange',sinkChanged)
  let ending = false,
    played = 0,
    next = 0,
    underruns = 0,
    closed = false
  let drainTimer: ReturnType<typeof setTimeout> | undefined
  let drainStarted: number | undefined
  const finish = (): void => {
    if (!ending || sources.size || closed || generations.get(id) !== generation) return
    // onended marks rendering complete, not delivery to the output device.
    const now = performance.now()
    drainStarted ??= now
    const sink = (context as AudioContext & { sinkId?: string | { type: string } }).sinkId
    const hasDeviceClock = typeof context.getOutputTimestamp === 'function' && typeof sink !== 'object'
    const delivered = next === 0 || (hasDeviceClock
      ? (context.getOutputTimestamp().contextTime ?? 0) >= next
      : now - drainStarted >= Math.max(50, ((context.baseLatency || 0) + (context.outputLatency || 0)) * 1000))
    if (delivered) {
      emit(id, 'drained', { frames: played })
      stop(id)
    } else if (now - drainStarted >= 2000) {
      emit(id, 'error', { message: 'Audio output did not finish draining' })
      stop(id)
    } else {
      drainTimer = setTimeout(finish, 10)
    }
  }
  const owner: Owner = {
    close() {
      if (closed) return
      closed = true
      clearTimeout(drainTimer)
      navigator.mediaDevices.removeEventListener('devicechange',deviceChanged)
      context.removeEventListener('sinkchange',sinkChanged)
      for (const source of sources) source.stop()
      sources.clear()
      void context.close()
    },
    write(pcm) {
      if (ending) throw new Error('Playback has ended')
      const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength),
        count = pcm.byteLength / 2
      const buffer = context.createBuffer(1, count, context.sampleRate),
        samples = buffer.getChannelData(0)
      for (let i = 0; i < count; i++)
        samples[i] = data.getInt16(i * 2, true) / 32768
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      sources.add(source)
      source.onended = () => {
        sources.delete(source)
        if (generations.get(id) !== generation) return
        played += count
        emit(id, 'position', { frames: played, underruns })
        finish()
      }
      if (next === 0) next = context.currentTime + Math.max(0.015, Number(command.prerollMs)/1000)
      else if (next < context.currentTime) {
        underruns++
        next = context.currentTime + Math.max(0.015, Number(command.rePrerollMs)/1000)
      }
      source.start(next)
      next += buffer.duration
    },
    end() {
      ending = true
      finish()
    }
  }
  owners.set(id, owner)
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const matches = devices.filter(
      (d) =>
        d.kind === 'audiooutput' &&
        d.label === command.device &&
        !['default', 'communications'].includes(d.deviceId)
    )
    if(command.device!=='default') {
      if (matches.length !== 1)throw new Error('Selected output is unavailable; no fallback')
      selectedSink=matches[0].deviceId
      if(!('setSinkId' in context))throw new Error('This browser cannot select an audio output')
      await (context as AudioContext & {setSinkId(id:string):Promise<void>}).setSinkId(selectedSink)
    }
    if (generations.get(id) !== generation) {
      owner.close()
      return
    }
    await resumed
    emit(id, 'ready')
  } catch (error) {
    owner.close()
    throw error
  }
}
export function audioCommand(command: Record<string, unknown>): void {
  const id = String(command.id)
  if (command.type === 'stop') {
    stop(id)
    return
  }
  if (command.type === 'mute') {
    owners.get(id)?.setMuted?.(Boolean(command.muted))
    emit(id, 'muted', { muted: Boolean(command.muted) })
    return
  }
  if (command.type === 'write') {
    try {
      owners.get(id)?.write?.(command.pcm as Uint8Array)
    } catch {
      emit(id, 'error', { message: 'Audio playback failed' })
      stop(id)
    }
    return
  }
  if (command.type === 'end') {
    owners.get(id)?.end?.()
    return
  }
  const generation = {}
  generations.set(id, generation)
  const operation =
    command.type === 'devices'
      ? navigator.mediaDevices.enumerateDevices().then((devices) => {
          emit(id, 'devices', { devices: devices.map((d) => d.toJSON()) })
          stop(id)
        })
      : command.type === 'authorize'
        ? authorizeDevices(id, generation)
        : command.type === 'relay'
          ? relay(id, generation)
          : command.type === 'capture'
            ? capture(id, command, generation)
            : playback(id, command, generation)
  void operation.catch((error) => {
    if (generations.get(id) === generation) {
      emit(id, 'error', {
        message:
          error instanceof Error ? error.message : 'Audio operation failed'
      })
      stop(id)
    }
  })
}

export function closeAudio():void { for(const id of [...generations.keys()])stop(id) }
