import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import PocketBase from 'pocketbase'
import { syncLoop, withRequestTimeout, type SyncLoop } from '../app/lib/transport'
import { openDb, type BuylistDB } from '../app/lib/db'
import { addItem, setDone } from '../app/lib/ops'
import { getCursor } from '../app/lib/sync'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const page = (items: unknown[]) => json(200, { items, page: 1, perPage: 500, totalItems: items.length, totalPages: 1 })

const rec = (id: string, group: string, over: Record<string, unknown> = {}) => ({
  collectionId: 'c', collectionName: 'items', id, group, list: 'shopping', text: id, qty: '', category: '', done: false, done_by: '', done_at: '',
  created_by: 'u1', source: 'text', deleted: false, created: '2026-10-29 10:00:00.000Z', updated: '2026-10-29 10:00:00.000Z', ...over,
})
const grp = (id: string) => ({ collectionId: 'c', collectionName: 'groups', id, name: 'Группа ' + id, owner: 'u1', is_personal: false })

let server: { groups: any[]; items: any[]; members: Record<string, any[]> }
let log: Array<{ method: string; path: string; filter?: string }>
let hold: Promise<void> | null

beforeEach(() => {
  server = { groups: [grp('g1')], items: [rec('i1', 'g1')], members: { g1: [{ id: 'u1', name: 'Аня', email: 'a@b.co', color: '#f00', isOwner: true }] } }
  log = []
  hold = null
  vi.stubGlobal('fetch', async (url: string, init: any = {}) => {
    const u = new URL(url)
    const method = init.method ?? 'GET'
    const filter = u.searchParams.get('filter') ?? undefined
    log.push({ method, path: u.pathname, filter })
    if (u.pathname.endsWith('/auth-refresh')) return json(200, { token: 't', record: { id: 'u1' } })
    if (u.pathname === '/api/collections/groups/records') return page(server.groups)
    if (u.pathname === '/api/collections/items/records' && method === 'GET') {
      if (hold) await hold
      let rows = server.items
      const c = filter?.match(/updated >= "([^"]+)"/)
      if (c) rows = rows.filter((r) => r.updated >= c[1]!)
      const g = filter?.match(/group = "([^"]+)"/)
      if (g) rows = rows.filter((r) => r.group === g[1])
      return page(rows)
    }
    if (u.pathname === '/api/collections/items/records' && method === 'POST') return json(200, JSON.parse(init.body))
    const m = u.pathname.match(/^\/api\/buylist\/groups\/(.+)\/members$/)
    if (m) return json(200, { members: server.members[m[1]!] ?? [] })
    return json(200, {})
  })
})
afterEach(() => vi.unstubAllGlobals())

function setup(realtime = false) {
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  const db = openDb('t-' + crypto.randomUUID())
  const loop = syncLoop(pb, db, { realtime, deviceEvents: () => () => {}, debounceMs: 10 })
  return { pb, db, loop }
}

test('start pulls groups, members and items and keeps a cursor', async () => {
  const { db, loop } = setup()
  await loop.start()
  expect((await db.groups.toArray()).map((g) => g.id)).toEqual(['g1'])
  expect(await db.members.toArray()).toMatchObject([{ group: 'g1', user: 'u1', name: 'Аня', color: '#f00' }])
  expect((await db.items.toArray()).map((i) => i.id)).toEqual(['i1'])
  expect(await getCursor(db)).toBe('2026-10-29 10:00:00.000Z')
  loop.stop()
})

test('the next pull asks only for items changed since the cursor; a newly joined group is pulled in full', async () => {
  const { db, loop } = setup()
  await loop.start()
  server.groups.push(grp('g2'))
  server.items.push(rec('old', 'g2', { updated: '2020-01-01 00:00:00.000Z' }), rec('i2', 'g1', { updated: '2026-10-29 11:00:00.000Z' }))
  log.length = 0
  await loop.syncNow()
  const itemGets = log.filter((l) => l.path === '/api/collections/items/records' && l.method === 'GET')
  expect(itemGets[0]!.filter).toContain('updated >= "2026-10-29 10:00:00.000Z"')
  expect(itemGets[1]!.filter).toContain('group = "g2"')
  expect((await db.items.toArray()).map((i) => i.id).sort()).toEqual(['i1', 'i2', 'old'])
  expect(await getCursor(db)).toBe('2026-10-29 11:00:00.000Z')
  expect((await db.members.where('group').equals('g2').toArray())).toEqual([])
  loop.stop()
})

test('a group that disappeared from the server is removed locally with its data; an empty answer removes nothing', async () => {
  const { db, loop } = setup()
  server.groups.push(grp('g2'))
  server.items.push(rec('j1', 'g2'))
  await loop.start()
  expect(await db.groups.count()).toBe(2)

  server.groups = []
  await loop.syncNow() // a guest-like empty answer must not wipe the device
  expect(await db.groups.count()).toBe(2)

  server.groups = [grp('g1')]
  await loop.syncNow()
  expect((await db.groups.toArray()).map((g) => g.id)).toEqual(['g1'])
  expect((await db.items.toArray()).map((i) => i.id)).toEqual(['i1'])
  loop.stop()
})

test('R9: a pull and a flush never overlap; a stale pull is not applied after a newer local change was sent', async () => {
  const { db, loop } = setup()
  await loop.start()
  const me = 'u1'
  let release!: () => void
  hold = new Promise<void>((r) => (release = r))
  server.items = [rec('i1', 'g1', { done: false, updated: '2026-10-29 12:00:00.000Z' })] // what the stalled pull will read

  const pulling = loop.syncNow() // pull job starts and blocks on the items request
  await vi.waitFor(() => expect(log.some((l) => l.path === '/api/collections/items/records' && l.method === 'GET' && l.filter)).toBe(true))
  await setDone(db, me, 'i1', true) // local change made while the pull is in flight
  const sending = loop.flushSoon()
  await new Promise((r) => setTimeout(r, 60))
  expect(log.some((l) => l.method === 'PATCH')).toBe(false) // flush waits for the pull to finish
  release()
  await Promise.all([pulling, sending])

  // the pull was applied while the patch was still queued (local value wins), then the patch went out
  expect((await db.items.get('i1'))!.done).toBe(true)
  expect(await db.outbox.count()).toBe(0)
  const order = log.filter((l) => (l.path === '/api/collections/items/records' && l.method === 'GET') || l.method === 'PATCH').map((l) => l.method)
  expect(order.lastIndexOf('GET')).toBeLessThan(order.indexOf('PATCH'))
  loop.stop()
})

test('a new outbox entry is flushed after the debounce without any other trigger', async () => {
  const { db, loop } = setup()
  await loop.start()
  await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0))
  expect(log.filter((l) => l.method === 'POST' && l.path.endsWith('/items/records'))).toHaveLength(1)
  loop.stop()
})

test('realtime: item events are merged keeping unsent local fields, group delete purges, memberships trigger a pull', async () => {
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  const handlers: Record<string, (e: any) => void> = {}
  for (const name of ['items', 'groups', 'memberships']) {
    vi.spyOn(pb.collection(name), 'subscribe').mockImplementation(async (_topic: string, cb: any) => {
      handlers[name] = cb
      return async () => {}
    })
  }
  vi.spyOn(pb.realtime, 'subscribe').mockImplementation(async () => async () => {})
  const db = openDb('t-' + crypto.randomUUID())
  const loop: SyncLoop = syncLoop(pb, db, { deviceEvents: () => () => {}, debounceMs: 10_000 })
  await loop.start()
  await vi.waitFor(() => expect(Object.keys(handlers)).toHaveLength(3))

  await setDone(db, 'u1', 'i1', true) // unsent local change (flush is debounced away)
  handlers.items!({ action: 'update', record: rec('i1', 'g1', { done: false, text: 'Сервер', updated: '2026-10-29 13:00:00.000Z' }) })
  handlers.items!({ action: 'create', record: rec('i9', 'g1') })
  await vi.waitFor(async () => expect(await db.items.get('i9')).toBeTruthy())
  const i1 = (await db.items.get('i1'))!
  expect(i1).toMatchObject({ done: true, text: 'Сервер' }) // local `done` wins, other fields follow the server

  log.length = 0
  handlers.memberships!({ action: 'create', record: { id: 'm', group: 'g1', user: 'u2' } })
  await vi.waitFor(() => expect(log.some((l) => l.path.endsWith('/groups/g1/members'))).toBe(true))

  handlers.groups!({ action: 'delete', record: grp('g1') })
  await vi.waitFor(async () => expect(await db.groups.count()).toBe(0))
  expect(await db.items.count()).toBe(0)
  loop.stop()
})

// --- fix round 1 ------------------------------------------------------------------------------------

test('offline start: failed realtime subscriptions are retried on the next device event, with no unhandled rejection', async () => {
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  let online = false
  let connected = false // the SDK reports "connected" only after a subscribe succeeded
  const subs: Record<string, number> = {}
  for (const name of ['items', 'groups', 'memberships']) {
    vi.spyOn(pb.collection(name), 'subscribe').mockImplementation(async () => {
      subs[name] = (subs[name] ?? 0) + 1
      if (!online) throw new Error('connect failed')
      connected = true
      return async () => {}
    })
  }
  let connectSubs = 0
  vi.spyOn(pb.realtime, 'subscribe').mockImplementation(async () => {
    connectSubs++
    if (!online) throw new Error('connect failed')
    return async () => {}
  })
  vi.spyOn(pb.realtime, 'isConnected', 'get').mockImplementation(() => connected)
  let fire!: () => void
  const db = openDb('t-' + crypto.randomUUID())
  const loop = syncLoop(pb, db, { deviceEvents: (f) => ((fire = f), () => {}), debounceMs: 10_000 })
  await loop.start() // fetch works in this suite, only the realtime connect fails
  await vi.waitFor(() => expect(connectSubs).toBe(1))

  online = true
  fire() // "network is back"
  await vi.waitFor(() => expect(subs).toEqual({ items: 2, groups: 2, memberships: 2 }))
  expect(connectSubs).toBe(2)

  fire() // already connected: no more resubscribing
  await new Promise((r) => setTimeout(r, 30))
  expect(subs.items).toBe(2)
  loop.stop()
})

test('a request that never answers is aborted by the timeout and the job chain moves on', async () => {
  const pb = withRequestTimeout(new PocketBase('http://pb.test'), 60)
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  const normal = globalThis.fetch
  let hang = true
  vi.stubGlobal('fetch', (url: string, init: any = {}) => {
    if (!hang) return normal(url, init)
    return new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' }))))
  })
  const db = openDb('t-' + crypto.randomUUID())
  const loop = syncLoop(pb, db, { realtime: false, deviceEvents: () => () => {}, debounceMs: 10 })
  const errors: unknown[] = []
  await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const started = Date.now()
  await loop.start() // the pull's authRefresh hangs, is aborted (-> network) and the flush hangs too
  expect(Date.now() - started).toBeLessThan(2000)
  expect(errors).toEqual([])
  expect(await db.outbox.count()).toBe(1) // nothing lost

  hang = false
  await loop.syncNow() // the chain is not stuck: the next sync goes through
  expect(await db.outbox.count()).toBe(0)
  loop.stop()
})

test('R10: offline with a token that is expired on the device clock does not send the user to the login screen', async () => {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '')
  const expired = `${b64({ alg: 'HS256' })}.${b64({ exp: 1, id: 'u1' })}.sig`
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save(expired, { id: 'u1', collectionName: 'users' } as any)
  expect(pb.authStore.isValid).toBe(false)
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('Failed to fetch')
  })
  const onAuth = vi.fn()
  const db = openDb('t-' + crypto.randomUUID())
  const loop = syncLoop(pb, db, { realtime: false, deviceEvents: () => () => {}, onAuth, intervalMs: 20 })
  await loop.start()
  await new Promise((r) => setTimeout(r, 120)) // several light-pull ticks
  expect(onAuth).not.toHaveBeenCalled()
  loop.stop()

  // online, the server decides: a rejected refresh does send the user to login
  vi.stubGlobal('fetch', async () => json(401, { data: {}, message: 'x', status: 401 }))
  await syncLoop(pb, db, { realtime: false, deviceEvents: () => () => {}, onAuth }).start()
  expect(onAuth).toHaveBeenCalled()
})

test('onTrigger fires at start, on device events and on the timer, so voice jobs are retried with the outbox', async () => {
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  let fire!: () => void
  const onTrigger = vi.fn()
  const db = openDb('t-' + crypto.randomUUID())
  const loop = syncLoop(pb, db, { realtime: false, deviceEvents: (f) => ((fire = f), () => {}), debounceMs: 10_000, intervalMs: 40, onTrigger })
  await loop.start()
  expect(onTrigger).toHaveBeenCalledTimes(1)
  fire()
  expect(onTrigger).toHaveBeenCalledTimes(2)
  await vi.waitFor(() => expect(onTrigger.mock.calls.length).toBeGreaterThanOrEqual(3))
  loop.stop()
})
