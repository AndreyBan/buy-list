import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import PocketBase from 'pocketbase'
import { pbTransport } from '../app/lib/transport'
import { flush, TransportError, type TransportErrorKind } from '../app/lib/outbox'
import { openDb } from '../app/lib/db'
import { addItem, setDone } from '../app/lib/ops'
import type { Item } from '../app/lib/view'

// Bodies below were observed against PocketBase 0.40.6 (see the task 9 report).
const NOT_UNIQUE_ID = { data: { id: { code: 'validation_not_unique', message: 'Value must be unique.' } }, message: 'Failed to create record.', status: 400 }
const CREATE_REFUSED = { data: {}, message: 'Failed to create record.', status: 400 } // createRule failed: not a member
const NOT_FOUND = { data: {}, message: "The requested resource wasn't found.", status: 404 }
const UNAUTHORIZED = { data: {}, message: 'The request requires valid record authorization token.', status: 401 }

type Req = { method: string; path: string; body: any }
let reqs: Req[]
let routes: (r: Req) => Response | Promise<Response> | 'network'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ok = (body: unknown = {}) => json(200, body)

beforeEach(() => {
  reqs = []
  routes = () => ok()
  vi.stubGlobal('fetch', async (url: string, init: any = {}) => {
    const u = new URL(url)
    const r: Req = { method: init.method ?? 'GET', path: u.pathname, body: init.body ? JSON.parse(init.body) : undefined }
    reqs.push(r)
    const res = await routes(r)
    if (res === 'network') throw new TypeError('Failed to fetch')
    return res
  })
})
afterEach(() => vi.unstubAllGlobals())

function client() {
  const pb = new PocketBase('http://pb.test')
  pb.autoCancellation(false)
  pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
  return pb
}

const item = (over: Partial<Item> = {}): Item => ({
  id: 'abcde12345fghij', group: 'g1', list: 'shopping', text: 'Молоко', qty: '', category: '', done: false, done_by: '',
  done_at: '', created_by: 'u1', source: 'text', deleted: false, created: '2026-10-29 10:00:00.000Z', updated: '2026-10-29 10:00:00.000Z', ...over,
})

const AUTH_REFRESH = '/api/collections/users/auth-refresh'
const GROUP = '/api/collections/groups/records/g1'

async function kindOf(p: Promise<void>): Promise<TransportErrorKind | 'resolved'> {
  try {
    await p
    return 'resolved'
  } catch (e) {
    if (e instanceof TransportError) return e.kind
    throw e
  }
}

test('create posts the item as a record', async () => {
  const t = pbTransport(client())
  await t.create(item())
  expect(reqs).toHaveLength(1)
  expect(reqs[0]).toMatchObject({ method: 'POST', path: '/api/collections/items/records', body: { id: 'abcde12345fghij', group: 'g1', text: 'Молоко', done_by: '' } })
})

test('create: lost reply, retry gets "id not unique" -> conflict_exists (counts as sent)', async () => {
  routes = () => json(400, NOT_UNIQUE_ID)
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('conflict_exists')
})

test('create: other validation errors are fatal', async () => {
  routes = () => json(400, { data: { text: { code: 'validation_required', message: 'Cannot be blank.' } }, message: 'Failed to create record.', status: 400 })
  expect(await kindOf(pbTransport(client()).create(item({ text: '' })))).toBe('fatal')
})

test('create: no connection / aborted request -> network', async () => {
  routes = () => 'network'
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('network')
})

test.each([500, 502, 503, 429])('create: %i -> network (retry later)', async (status) => {
  routes = () => json(status, { message: 'x', data: {}, status })
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('network')
})

test('create: 401 -> auth', async () => {
  routes = () => json(401, UNAUTHORIZED)
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('auth')
})

test('create refused by the rule (kicked from the group): group is not readable -> gone', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 'tok2', record: { id: 'u1' } }) : r.path === GROUP ? json(404, NOT_FOUND) : json(400, CREATE_REFUSED))
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('gone')
})

test('create refused with the group still readable -> fatal', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 'tok2', record: { id: 'u1' } }) : r.path === GROUP ? ok({ id: 'g1' }) : json(400, CREATE_REFUSED))
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('fatal')
})

test('create refused because the token expired (guest requests get the same 400) -> auth, not gone', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? json(401, UNAUTHORIZED) : json(400, CREATE_REFUSED))
  expect(await kindOf(pbTransport(client()).create(item()))).toBe('auth')
})

test('update patches only the given fields and never sends group (R6)', async () => {
  await pbTransport(client()).update('abcde12345fghij', { done: true, done_by: 'u1' })
  expect(reqs[0]).toMatchObject({ method: 'PATCH', path: '/api/collections/items/records/abcde12345fghij', body: { done: true, done_by: 'u1' } })
  expect(reqs[0]!.body).not.toHaveProperty('group')
})

const groupOf = async () => 'g1'

test('update 404 with the group gone (403/404) -> gone', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 't', record: { id: 'u1' } }) : r.path === GROUP ? json(403, { data: {}, message: 'no', status: 403 }) : json(404, NOT_FOUND))
  expect(await kindOf(pbTransport(client(), { groupOf }).update('i1', { done: true }))).toBe('gone')
})

test('update 404 with the group still readable -> fatal (the item is missing, not the group)', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 't', record: { id: 'u1' } }) : r.path === GROUP ? ok({ id: 'g1' }) : json(404, NOT_FOUND))
  expect(await kindOf(pbTransport(client(), { groupOf }).update('i1', { done: true }))).toBe('fatal')
})

test('update 404 with an expired token -> auth, the queue must not lose the group', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? json(401, UNAUTHORIZED) : json(404, NOT_FOUND))
  expect(await kindOf(pbTransport(client(), { groupOf }).update('i1', { done: true }))).toBe('auth')
})

test('update 404 and the group check cannot reach the server -> network (nothing is dropped)', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 't', record: { id: 'u1' } }) : r.path === GROUP ? 'network' : json(404, NOT_FOUND))
  expect(await kindOf(pbTransport(client(), { groupOf }).update('i1', { done: true }))).toBe('network')
})

test('update 404 for an item whose group is unknown locally -> fatal', async () => {
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 't', record: { id: 'u1' } }) : json(404, NOT_FOUND))
  expect(await kindOf(pbTransport(client(), { groupOf: async () => undefined }).update('i1', { done: true }))).toBe('fatal')
})

test('update 403 -> gone; 401 -> auth; no connection -> network; 500 -> network; other 4xx -> fatal', async () => {
  const t = () => pbTransport(client(), { groupOf })
  routes = (r) => (r.path === AUTH_REFRESH ? ok({ token: 't', record: { id: 'u1' } }) : json(403, { data: {}, message: 'no', status: 403 }))
  expect(await kindOf(t().update('i1', { done: true }))).toBe('gone')
  routes = () => json(401, UNAUTHORIZED)
  expect(await kindOf(t().update('i1', { done: true }))).toBe('auth')
  routes = () => 'network'
  expect(await kindOf(t().update('i1', { done: true }))).toBe('network')
  routes = () => json(500, { data: {}, message: 'x', status: 500 })
  expect(await kindOf(t().update('i1', { done: true }))).toBe('network')
  routes = () => json(400, { data: { text: { code: 'validation_required', message: 'x' } }, message: 'x', status: 400 })
  expect(await kindOf(t().update('i1', { text: '' }))).toBe('fatal')
})

// --- through the real outbox ------------------------------------------------------------------------

const dbName = () => 't-' + crypto.randomUUID()

test('a create whose reply was lost leaves the queue as sent and the local item stays (Review Focus 2)', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  routes = () => json(400, NOT_UNIQUE_ID)
  expect(await flush(db, pbTransport(client(), { groupOf: async (id) => (await db.items.get(id))?.group }))).toBe('done')
  expect(await db.outbox.count()).toBe(0)
  expect((await db.items.get(a.id))?.text).toBe('Молоко')
})

test('kicked from a group with queued ops: its ops, items and group are dropped, other groups still send', async () => {
  const db = openDb(dbName())
  await db.groups.bulkPut([{ id: 'g1', name: 'Семья' }, { id: 'g2', name: 'Дача' }])
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db, 'u1', a.id, true)
  const b = await addItem(db, 'u1', 'g2', 'shopping', 'Хлеб')
  routes = (r) => {
    if (r.path === AUTH_REFRESH) return ok({ token: 't', record: { id: 'u1' } })
    if (r.path === GROUP) return json(404, NOT_FOUND)
    if (r.body?.group === 'g1' || r.path.endsWith('/' + a.id)) return json(r.method === 'POST' ? 400 : 404, r.method === 'POST' ? CREATE_REFUSED : NOT_FOUND)
    return ok()
  }
  const t = pbTransport(client(), { groupOf: async (id) => (await db.items.get(id))?.group })
  expect(await flush(db, t)).toBe('done')
  expect(await db.outbox.count()).toBe(0)
  expect(await db.groups.toArray()).toEqual([{ id: 'g2', name: 'Дача' }])
  expect((await db.items.toArray()).map((i) => i.id)).toEqual([b.id])
})
