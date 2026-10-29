import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Dexie from 'dexie'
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
import { endSession, getDb, startSession, syncNow } from '../app/lib/session'
import { addItem } from '../app/lib/ops'
import { enqueueVoice } from '../app/lib/voiceQueue'
import { getPendingInvite, setHideDone, setLastSeen, setPendingInvite, getHideDone, getLastSeen } from '../app/lib/prefs'
import { useUi } from '../app/stores/ui'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const page = (items: unknown[]) => json(200, { items, page: 1, perPage: 500, totalItems: items.length, totalPages: 1 })

let log: Array<{ method: string; path: string; token: string; body?: string }>
let gate: Promise<void> | null
let release: () => void

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  log = []
  gate = null
  class FakeEventSource {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  }
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', async (url: string, init: any = {}) => {
    const u = new URL(url)
    const method = init.method ?? 'GET'
    log.push({ method, path: u.pathname, token: init.headers?.Authorization ?? '', body: init.body })
    if (u.pathname.endsWith('/auth-refresh')) return json(200, { token: init.headers?.Authorization, record: { id: 'u' } })
    if (u.pathname === '/api/collections/items/records' && method === 'POST') {
      if (gate) await gate // the request of user A hangs until the test lets it through
      return json(200, JSON.parse(init.body))
    }
    if (u.pathname.startsWith('/api/collections/')) return page([])
    return json(200, {})
  })
  pb.authStore.save('tokenA', { id: 'userA', collectionName: 'users' } as never)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await endSession().catch(() => {})
})

const itemPosts = () => log.filter((r) => r.method === 'POST' && r.path === '/api/collections/items/records')

test('sign-out waits for the request in flight, then wipes the queue, the database, the token and the prefs', async () => {
  await startSession() // empty queue: the first pull and flush are done
  setPendingInvite('INV')
  setHideDone('g1', 'shopping', true)
  setLastSeen('g1', '2026-10-29T10:00:00.000Z')
  useUi().currentGroup = 'g1'
  useUi().snackbar = { text: 'x' }

  let held!: () => void
  gate = new Promise<void>((r) => (held = r))
  release = held
  const db = getDb()
  await addItem(db, 'userA', 'g1', 'shopping', 'молоко')
  await addItem(db, 'userA', 'g1', 'shopping', 'хлеб')
  await vi.waitFor(() => expect(itemPosts().length).toBe(1)) // the loop is sending the first op, and hangs there

  let done = false
  const out = endSession().then(() => (done = true))
  await new Promise((r) => setTimeout(r, 50))
  expect(done).toBe(false) // waits for the running job
  expect(pb.authStore.token).toBe('tokenA') // the token is still the old one while a request may use it

  release()
  await out

  expect(pb.authStore.token).toBe('')
  expect(await Dexie.exists('buylist')).toBe(false)
  expect(getPendingInvite()).toBeNull()
  expect(getHideDone('g1', 'shopping')).toBe(false)
  expect(getLastSeen('g1')).toBeNull()
  const ui = useUi()
  expect(ui.currentGroup).toBeNull()
  expect(ui.snackbar).toBeNull()
  expect(ui.needLogin).toBe(true)
})

test('after another user signs in nothing of the old queue is sent with the new token', async () => {
  await startSession()
  let held!: () => void
  gate = new Promise<void>((r) => (held = r))
  const oldDb = getDb()
  await addItem(oldDb, 'userA', 'g1', 'shopping', 'молоко')
  await addItem(oldDb, 'userA', 'g1', 'shopping', 'хлеб')
  await enqueueVoice(oldDb, 'g1', { text: 'яйца' } as never)
  await vi.waitFor(() => expect(itemPosts().length).toBe(1))

  void syncNow() // a pull and a flush queued behind the request in flight
  const out = endSession()
  held()
  await out
  const sentBeforeSwitch = log.length
  await new Promise((r) => setTimeout(r, 400))
  expect(log.length).toBe(sentBeforeSwitch) // the old loop is really silent: no timers, no queued jobs

  // user B signs in on the same device
  pb.authStore.save('tokenB', { id: 'userB', collectionName: 'users' } as never)
  await startSession()
  await new Promise((r) => setTimeout(r, 400)) // longer than the flush debounce

  const fresh = getDb()
  expect(fresh).not.toBe(oldDb)
  expect(await fresh.outbox.count()).toBe(0)
  expect(await fresh.voiceJobs.count()).toBe(0)
  const withB = log.slice(sentBeforeSwitch).filter((r) => r.token === 'tokenB')
  expect(withB.length).toBeGreaterThan(0) // B's own session works
  expect(withB.filter((r) => r.method === 'POST' && r.path.includes('/records'))).toEqual([])
  expect(withB.some((r) => r.body?.includes('хлеб') || r.body?.includes('яйца'))).toBe(false)
  expect(log.filter((r) => r.token === 'tokenA').length).toBeGreaterThan(0)
  expect(itemPosts().every((r) => r.token === 'tokenA')).toBe(true)
})
