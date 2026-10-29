import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { openDb, type BuylistDB } from '../app/lib/db'
import type { HoldSession, VoiceResult } from '../app/lib/voice'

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
