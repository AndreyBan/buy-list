import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { openDb, type BuylistDB } from '../app/lib/db'
import { VOICE_TIMING, type HoldSession, type VoiceResult } from '../app/lib/voice'

let db: BuylistDB
const flushVoiceJobs = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../app/lib/session', () => ({ getDb: () => db, flushVoiceJobs }))

import MicButton from '../app/components/MicButton.vue'
import VoicePending from '../app/components/VoicePending.vue'
import { useUi } from '../app/stores/ui'

function fakeSession(result: VoiceResult | null = { text: 'молоко' }, pressError?: Error) {
  const calls: string[] = []
  const session: HoldSession = {
    partial: ref('молоко и'),
    mode: ref<'recognizer' | 'recorder'>('recognizer'),
    async press() {
      calls.push('press')
      if (pressError) throw pressError
    },
    async release() {
      calls.push('release')
      return result
    },
    async cancel() {
      calls.push('cancel')
    },
  }
  return { session, calls }
}

beforeEach(() => {
  setActivePinia(createPinia())
  db = openDb(`t-${Math.random()}`)
  flushVoiceJobs.mockClear()
})
afterEach(async () => {
  await db.delete()
})

const ev = (clientX: number) => ({ pointerId: 1, clientX })

describe('MicButton', () => {
  test('hold shows the hint panel with the partial text; letting go releases, queues the job and flushes', async () => {
    const { session, calls } = fakeSession()
    const w = mount(MicButton, { props: { group: 'g1', session } })
    expect(w.find('.panel').exists()).toBe(false)

    await w.find('button').trigger('pointerdown', ev(100))
    expect(w.find('.panel').text()).toContain('отпусти — отправить, смахни влево — отмена')
    expect(w.find('.panel').text()).toContain('молоко и')

    await w.find('button').trigger('pointerup', ev(95))
    await flushPromises()
    expect(calls).toEqual(['press', 'release'])
    expect(w.find('.panel').exists()).toBe(false)
    expect(await db.voiceJobs.toArray()).toMatchObject([{ group: 'g1', payload: { text: 'молоко' }, state: 'sending' }])
    expect(flushVoiceJobs).toHaveBeenCalledTimes(1)
  })

  test('a recording is queued as audio', async () => {
    const { session } = fakeSession({ audio: 'QQ==', format: 'aac' })
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(100))
    await w.find('button').trigger('pointerup', ev(100))
    await flushPromises()
    expect(await db.voiceJobs.toArray()).toMatchObject([{ payload: { audio: 'QQ==', format: 'aac' } }])
  })

  test('swipe left by more than 80 px cancels: nothing is queued or sent', async () => {
    const { session, calls } = fakeSession()
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(200))
    await w.find('button').trigger('pointermove', ev(110))
    expect(w.find('.panel').classes()).toContain('cancel')
    await w.find('button').trigger('pointerup', ev(110))
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
    expect(await db.voiceJobs.count()).toBe(0)
    expect(flushVoiceJobs).not.toHaveBeenCalled()
  })

  test('a swipe of exactly 80 px or less still sends', async () => {
    const { session, calls } = fakeSession()
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(200))
    await w.find('button').trigger('pointerup', ev(120))
    await flushPromises()
    expect(calls).toEqual(['press', 'release'])
  })

  test('the system taking the touch over (pointercancel) cancels', async () => {
    const { session, calls } = fakeSession()
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(100))
    await w.find('button').trigger('pointercancel', ev(100))
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
  })

  test('nothing recognised: no job', async () => {
    const { session } = fakeSession(null)
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(100))
    await w.find('button').trigger('pointerup', ev(100))
    await flushPromises()
    expect(await db.voiceJobs.count()).toBe(0)
    expect(flushVoiceJobs).not.toHaveBeenCalled()
  })

  test('no microphone: a snackbar, and letting go queues nothing', async () => {
    const { session } = fakeSession(null, new Error('denied'))
    const w = mount(MicButton, { props: { group: 'g1', session } })
    await w.find('button').trigger('pointerdown', ev(100))
    await flushPromises()
    expect(useUi().snackbar?.text).toBe('Нет доступа к микрофону')
    await w.find('button').trigger('pointerup', ev(100))
    await flushPromises()
    expect(await db.voiceJobs.count()).toBe(0)
  })

  test('without a group the button is disabled', () => {
    const w = mount(MicButton, { props: { group: '', session: fakeSession().session } })
    expect(w.find('button').attributes('disabled')).toBeDefined()
  })
})

describe('MicButton safety nets (a lost pointer event must not leave the mic open or the button dead)', () => {
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  const holdThenLose = async (props: Record<string, unknown> = {}) => {
    const fs = fakeSession()
    const w = mount(MicButton, { props: { group: 'g1', session: fs.session, ...props }, attachTo: document.body })
    await w.find('button').trigger('pointerdown', ev(100))
    expect(w.find('.panel').exists()).toBe(true)
    return { ...fs, w }
  }

  const buttonIsAlive = async (w: ReturnType<typeof mount>, calls: string[]) => {
    calls.length = 0
    await w.find('button').trigger('pointerdown', { pointerId: 2, clientX: 100 })
    expect(calls).toEqual(['press'])
    await w.find('button').trigger('pointerup', { pointerId: 2, clientX: 100 })
    await flushPromises()
    expect(calls).toEqual(['press', 'release'])
  }

  test('a hold that lasts too long is cancelled by the watchdog and the button works again', async () => {
    vi.useFakeTimers()
    const { w, calls } = await holdThenLose()
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.holdMaxMs + 10)
    expect(calls).toEqual(['press', 'cancel'])
    expect(w.find('.panel').exists()).toBe(false)
    vi.useRealTimers()
    await buttonIsAlive(w, calls)
    w.unmount()
  })

  test('a normal release stops the watchdog: no late cancel', async () => {
    vi.useFakeTimers()
    const { w, calls } = await holdThenLose()
    await w.find('button').trigger('pointerup', ev(100))
    await vi.advanceTimersByTimeAsync(VOICE_TIMING.holdMaxMs * 2)
    expect(calls).toEqual(['press', 'release'])
    w.unmount()
  })

  test('the app going to the background cancels the hold', async () => {
    const { w, calls } = await holdThenLose()
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
    expect(w.find('.panel').exists()).toBe(false)
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await buttonIsAlive(w, calls)
    w.unmount()
  })

  test('window blur (e.g. the permission prompt) cancels the hold', async () => {
    const { w, calls } = await holdThenLose()
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
    w.unmount()
  })

  test('losing the pointer capture cancels the hold', async () => {
    const { w, calls } = await holdThenLose()
    await w.find('button').trigger('lostpointercapture', ev(100))
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
    w.unmount()
  })

  test('lostpointercapture after a normal pointerup is not a second cancel', async () => {
    const { w, calls } = await holdThenLose()
    await w.find('button').trigger('pointerup', ev(100))
    await w.find('button').trigger('lostpointercapture', ev(100))
    await flushPromises()
    expect(calls).toEqual(['press', 'release'])
    w.unmount()
  })

  test('the button becoming disabled mid-hold (no group any more) cancels the hold', async () => {
    const { w, calls } = await holdThenLose()
    await w.setProps({ group: '' })
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
    w.unmount()
  })

  test('unmounting mid-hold cancels', async () => {
    const { w, calls } = await holdThenLose()
    w.unmount()
    await flushPromises()
    expect(calls).toEqual(['press', 'cancel'])
  })

  test('a failed press frees the button at once, without waiting for a release that may never come', async () => {
    const { session, calls } = fakeSession(null, new Error('denied'))
    const w = mount(MicButton, { props: { group: 'g1', session }, attachTo: document.body })
    await w.find('button').trigger('pointerdown', ev(100))
    await flushPromises()
    expect(w.find('.panel').exists()).toBe(false)
    calls.length = 0
    await w.find('button').trigger('pointerdown', { pointerId: 2, clientX: 100 })
    expect(calls).toEqual(['press'])
    w.unmount()
  })
})

describe('VoicePending', () => {
  const job = (opId: string, state: 'sending' | 'waiting' | 'failed') => ({
    opId, group: 'g1', payload: { text: 'x' }, state, createdAt: 1,
  })

  test('sending -> «Разбираю…», waiting -> «Ждёт сети…»', () => {
    const w = mount(VoicePending, { props: { jobs: [job('a', 'sending'), job('b', 'waiting')] } })
    expect(w.findAll('.chip').map((c) => c.text().replace(/^\S+\s/, ''))).toEqual(['Разбираю…', 'Ждёт сети…'])
  })

  test('nothing pending, nothing shown', () => {
    expect(mount(VoicePending, { props: { jobs: [] } }).find('.pending').exists()).toBe(false)
  })
})
