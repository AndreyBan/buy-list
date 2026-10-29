import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// The plugin-backed recognizer wrapper against a fake plugin: it encodes the Android plugin's quirks (no error events,
// stop() that never resolves, final text as one more partial event), so the timing rules are worth pinning down.
const plugin = vi.hoisted(() => {
  const listeners: Record<string, (d: any) => void> = {}
  return {
    listeners,
    listening: true,
    stopCalls: 0,
    emit: (name: string, data: any) => listeners[name]?.(data),
  }
})

vi.mock('@capacitor-community/speech-recognition', () => ({
  SpeechRecognition: {
    available: async () => ({ available: true }),
    addListener: async (name: string, cb: (d: any) => void) => {
      plugin.listeners[name] = cb
      return { remove: async () => void delete plugin.listeners[name] }
    },
    start: async () => {
      plugin.listening = true
    },
    stop: () => {
      plugin.stopCalls++
      return new Promise(() => {}) // like the Android plugin: never resolves
    },
    isListening: async () => ({ listening: plugin.listening }),
  },
}))
vi.mock('capacitor-voice-recorder', () => ({
  VoiceRecorder: { hasAudioRecordingPermission: async () => ({ value: true }), requestAudioRecordingPermission: async () => ({ value: true }) },
}))

import { createRecognizer, VOICE_TIMING } from '../app/lib/voice'

beforeEach(() => {
  vi.useFakeTimers()
  plugin.listening = true
  plugin.stopCalls = 0
  for (const k of Object.keys(plugin.listeners)) delete plugin.listeners[k]
})
afterEach(() => vi.useRealTimers())

async function setup() {
  const rec = createRecognizer()
  const onEnd = vi.fn()
  const onError = vi.fn()
  const onPartial = vi.fn()
  rec.onEnd(onEnd)
  rec.onError(onError)
  await rec.start(onPartial)
  return { rec, onEnd, onError, onPartial }
}

describe('recognizer wrapper timing', () => {
  test('the engine dies without hearing any speech: the error is reported within ~200 ms, no grace period', async () => {
    const { onError, onEnd } = await setup()
    plugin.listening = false
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.pollMs + 80)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()
    expect(VOICE_TIMING.pollMs + 80).toBeLessThanOrEqual(250)
  })

  test('speech began but the final text comes late (no partials before): it is kept, not treated as a failure', async () => {
    const { onError, onEnd, onPartial } = await setup()
    plugin.emit('listeningState', { status: 'started' })
    plugin.listening = false
    plugin.emit('listeningState', { status: 'stopped' })
    await vi.advanceTimersByTimeAsync(1000) // well past the plain grace period
    plugin.emit('partialResults', { matches: ['молоко и хлеб'] })
    expect(onPartial).toHaveBeenCalledWith('молоко и хлеб')
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.graceStartedMs)
    expect(onError).not.toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  test('speech began and no text ever arrives: an error, after the longer grace', async () => {
    const { onError } = await setup()
    plugin.emit('listeningState', { status: 'started' })
    plugin.listening = false
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.pollMs + VOICE_TIMING.graceStartedMs - 100)
    expect(onError).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test('text was heard, then the engine stops: end (not error) after the short grace', async () => {
    const { onError, onEnd } = await setup()
    plugin.emit('partialResults', { matches: ['молоко'] })
    plugin.listening = false
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.pollMs + VOICE_TIMING.graceMs + 50)
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  test('stop() with nothing heard returns at once; abort() never waits', async () => {
    const { rec } = await setup()
    expect(await rec.stop()).toBe('') // resolved without advancing timers
    const second = await setup()
    await second.rec.abort()
    expect(plugin.stopCalls).toBe(2)
  })

  test('stop() after speech waits for the final text event and returns it', async () => {
    const { rec } = await setup()
    plugin.emit('listeningState', { status: 'started' })
    const stopped = rec.stop()
    await vi.advanceTimersByTimeAsync(200)
    plugin.emit('partialResults', { matches: ['молоко и хлеб'] })
    expect(await stopped).toBe('молоко и хлеб')
  })

  test('stop() gives up waiting for the final text after finalWaitMs', async () => {
    const { rec } = await setup()
    plugin.emit('partialResults', { matches: ['молоко'] })
    const stopped = rec.stop()
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.finalWaitMs)
    expect(await stopped).toBe('молоко')
  })
})
