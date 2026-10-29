import { describe, expect, test, vi } from 'vitest'
import { audioFormat, createHoldSession, type Recognizer, type Recorder } from '../app/lib/voice'

function fakeRecognizer(opts: { available?: boolean; failStart?: boolean } = {}) {
  let onPartial: (t: string) => void = () => {}
  let endCb: () => void = () => {}
  let errorCb: (e?: unknown) => void = () => {}
  const state = { starts: 0, stops: 0, aborts: 0, stopResult: '' }
  const rec: Recognizer = {
    async available() {
      return opts.available ?? true
    },
    async start(cb) {
      state.starts++
      onPartial = cb
      if (opts.failStart) throw new Error('start failed')
    },
    async stop() {
      state.stops++
      return state.stopResult
    },
    async abort() {
      state.aborts++
    },
    onEnd(cb) {
      endCb = cb
    },
    onError(cb) {
      errorCb = cb
    },
  }
  return { rec, state, partial: (t: string) => onPartial(t), end: () => endCb(), error: () => errorCb(new Error('no-speech')) }
}

function fakeRecorder() {
  const state = { starts: 0, stops: 0, cancels: 0 }
  const recorder: Recorder = {
    async start() {
      state.starts++
    },
    async stop() {
      state.stops++
      return { base64: 'QVVESU8=', format: 'aac' }
    },
    async cancel() {
      state.cancels++
    },
  }
  return { recorder, state }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('hold session', () => {
  test('recognizer available: the result is the text from partial results; recorder untouched', async () => {
    const r = fakeRecognizer()
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    expect(s.mode.value).toBe('recognizer')
    r.partial('молоко')
    r.partial('молоко и хлеб')
    expect(s.partial.value).toBe('молоко и хлеб')
    expect(await s.release()).toEqual({ text: 'молоко и хлеб' })
    expect(r.state.stops).toBe(1)
    expect(c.state.starts).toBe(0)
  })

  test('the text returned by stop() wins over the last partial', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    r.partial('молоко и хле')
    r.state.stopResult = 'молоко и хлеб'
    expect(await s.release()).toEqual({ text: 'молоко и хлеб' })
  })

  test('the recognizer ends by itself while the button is held: it is restarted and the texts are joined with a space', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    r.partial('купить молоко')
    r.end()
    await tick()
    expect(r.state.starts).toBe(2)
    r.partial('и хлеб')
    expect(s.partial.value).toBe('купить молоко и хлеб')
    expect(await s.release()).toEqual({ text: 'купить молоко и хлеб' })
  })

  test('an end caused by our own stop() on release does not restart', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    r.partial('молоко')
    const done = s.release()
    r.end()
    expect(await done).toEqual({ text: 'молоко' })
    await tick()
    expect(r.state.starts).toBe(1)
  })

  test('an error before any text switches to the recorder until the button is released', async () => {
    const r = fakeRecognizer()
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    r.error()
    await tick()
    expect(s.mode.value).toBe('recorder')
    expect(c.state.starts).toBe(1)
    expect(await s.release()).toEqual({ audio: 'QVVESU8=', format: 'aac' })
    expect(r.state.starts).toBe(1)
  })

  test('a recognizer that fails to start falls back to the recorder', async () => {
    const r = fakeRecognizer({ failStart: true })
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    expect(s.mode.value).toBe('recorder')
    expect(await s.release()).toEqual({ audio: 'QVVESU8=', format: 'aac' })
  })

  test('an error after some text keeps the text and does not start the recorder', async () => {
    const r = fakeRecognizer()
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    r.partial('молоко')
    r.error()
    await tick()
    expect(s.mode.value).toBe('recognizer')
    expect(c.state.starts).toBe(0)
    expect(await s.release()).toEqual({ text: 'молоко' })
  })

  test('recognizer unavailable: recorder straight away', async () => {
    const r = fakeRecognizer({ available: false })
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    expect(s.mode.value).toBe('recorder')
    expect(r.state.starts).toBe(0)
    expect(await s.release()).toEqual({ audio: 'QVVESU8=', format: 'aac' })
  })

  test('release with no recognized text gives null', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    expect(await s.release()).toBeNull()
  })

  test('cancel: release gives null and the recorder is cancelled', async () => {
    const r = fakeRecognizer({ available: false })
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    await s.cancel()
    expect(c.state.cancels).toBe(1)
    expect(await s.release()).toBeNull()
    expect(c.state.stops).toBe(0)
  })

  test('cancel with the recognizer stops it and drops the text', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    r.partial('молоко')
    await s.cancel()
    expect(r.state.aborts).toBe(1) // dropped at once, not waiting for a final text
    expect(r.state.stops).toBe(0)
    expect(await s.release()).toBeNull()
    expect(s.partial.value).toBe('')
  })

  test('release that comes before press finished still ends the session cleanly', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    const pressed = s.press()
    const released = s.release()
    await pressed
    expect(await released).toBeNull()
    expect(r.state.stops).toBe(1)
  })

  test('online() false at press: recorder mode straight away, the recognizer is neither asked nor started', async () => {
    const r = fakeRecognizer()
    const available = vi.spyOn(r.rec, 'available')
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder, async () => false)
    await s.press()
    expect(s.mode.value).toBe('recorder')
    expect(r.state.starts).toBe(0)
    expect(available).not.toHaveBeenCalled()
    expect(c.state.starts).toBe(1)
    expect(await s.release()).toEqual({ audio: 'QVVESU8=', format: 'aac' })
  })

  test('online() true at press: the recognizer is used', async () => {
    const r = fakeRecognizer()
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder, async () => true)
    await s.press()
    expect(s.mode.value).toBe('recognizer')
    expect(r.state.starts).toBe(1)
    expect(c.state.starts).toBe(0)
  })

  test('online() that rejects is treated as online', async () => {
    const r = fakeRecognizer()
    const c = fakeRecorder()
    const s = createHoldSession(r.rec, c.recorder, async () => {
      throw new Error('network plugin failed')
    })
    await s.press()
    expect(s.mode.value).toBe('recognizer')
    expect(r.state.starts).toBe(1)
    expect(c.state.starts).toBe(0)
  })

  test('error before text: the recognizer is aborted (not stopped, so no final-text wait) before the recorder starts', async () => {
    const r = fakeRecognizer()
    const order: string[] = []
    const c = fakeRecorder()
    const abort = r.rec.abort.bind(r.rec)
    r.rec.abort = async () => {
      order.push('abort')
      await abort()
    }
    const recStart = c.recorder.start.bind(c.recorder)
    c.recorder.start = async () => {
      order.push('recorder.start')
      await recStart()
    }
    const s = createHoldSession(r.rec, c.recorder)
    await s.press()
    r.error()
    await tick()
    expect(r.state.aborts).toBe(1)
    expect(r.state.stops).toBe(0)
    expect(order).toEqual(['abort', 'recorder.start'])
    expect(s.mode.value).toBe('recorder')
  })

  test('a second press after release starts a fresh session', async () => {
    const r = fakeRecognizer()
    const s = createHoldSession(r.rec, fakeRecorder().recorder)
    await s.press()
    r.partial('молоко')
    await s.release()
    await s.press()
    expect(s.partial.value).toBe('')
    r.partial('хлеб')
    expect(await s.release()).toEqual({ text: 'хлеб' })
  })
})

describe('audioFormat', () => {
  test.each([
    ['audio/aac', 'aac'],
    ['audio/mp4', 'm4a'],
    ['audio/x-m4a', 'm4a'],
    ['audio/m4a', 'm4a'],
    ['audio/webm', 'webm'],
    ['audio/webm;codecs=opus', 'webm'],
    ['AUDIO/AAC', 'aac'],
    ['audio/ogg', 'm4a'],
    ['', 'm4a'],
  ])('%s -> %s', (mime, format) => {
    expect(audioFormat(mime)).toBe(format)
  })
})
