import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import PocketBase from 'pocketbase'

vi.mock('@capacitor/preferences', () => ({ Preferences: { get: async () => ({ value: null }), set: async () => {}, remove: async () => {} } }))
vi.mock('../app/lib/api', async () => {
  const { default: PB } = await import('pocketbase')
  const pb = new PB('http://pb.test')
  pb.autoCancellation(false)
  return { pb }
})

import { pb } from '../app/lib/api'
import { endSession, flushVoiceJobs, getDb } from '../app/lib/session'
import { enqueueVoice } from '../app/lib/voiceQueue'

beforeEach(() => {
  setActivePinia(createPinia())
  pb.authStore.save('token', { id: 'user', collectionName: 'users' } as never)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await endSession()
})

test('voice jobs go to the app webhook under the configured n8n base URL', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    return new Response('{}', { status: 200 })
  })
  await enqueueVoice(getDb(), 'g1', { text: 'молоко' })

  await flushVoiceJobs()

  expect(requests).toEqual(['http://n8n.test/app/webhook/buylist-app'])
})
