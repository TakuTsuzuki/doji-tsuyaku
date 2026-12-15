import { afterEach, expect, it, vi } from 'vitest'
import { audioCommand, closeAudio, onAudio } from '../src/preload/windowsAudio'

afterEach(() => { closeAudio(); vi.unstubAllGlobals() })

function fixture(label: string) {
  const track = { label, stop: vi.fn() }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const getUserMedia = vi.fn(async () => stream)
  const addModule = vi.fn(async () => {})
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [], getUserMedia } })
  vi.stubGlobal('AudioContext', class {
    audioWorklet = { addModule }; destination = {}
    createMediaStreamSource() { return { connect: vi.fn() } }
    createGain() { return { gain: { value: 1 }, connect: vi.fn() } }
    resume = async () => {}; close = async () => {}
  })
  vi.stubGlobal('MediaStream', class {})
  vi.stubGlobal('AudioWorkletNode', class { port = {}; connect = vi.fn().mockReturnThis(); disconnect = vi.fn() })
  const events: { type: string; message?: unknown }[] = []
  const off = onAudio(event => events.push(event))
  return { track, events, addModule, off }
}

it.each(['NinjaMic 16ch (Virtual)', 'CABLE Output (VB-Audio Virtual Cable)'])('rejects OS default virtual input %s and releases it', async label => {
  const f = fixture(label)
  try {
    audioCommand({ id: 'default-input', type: 'capture', system: false, rate: 48000, chunk: 2400 })
    await vi.waitFor(() => expect(f.events.find(e => e.type === 'error')?.message).toContain('physical microphone'))
    expect(f.track.stop).toHaveBeenCalledOnce()
    expect(f.addModule).not.toHaveBeenCalled()
    expect(f.events.some(e => e.type === 'ready')).toBe(false)
  } finally { f.off() }
})

it('captures an OS default physical input and releases it on stop', async () => {
  const f = fixture('MacBook Pro Microphone')
  try {
    audioCommand({ id: 'default-input', type: 'capture', system: false, rate: 48000, chunk: 2400 })
    await vi.waitFor(() => expect(f.events.some(e => e.type === 'ready')).toBe(true))
    expect(f.events.some(e => e.type === 'error')).toBe(false)
    expect(f.addModule).toHaveBeenCalledWith('/audio-worklet.js')
    audioCommand({ id: 'default-input', type: 'stop' })
    expect(f.track.stop).toHaveBeenCalledOnce()
  } finally { f.off() }
})
