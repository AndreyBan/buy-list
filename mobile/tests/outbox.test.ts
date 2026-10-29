import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { openDb } from '../app/lib/db'
import { flush, TransportError, type Transport } from '../app/lib/outbox'
import { addItem, editText, setDone } from '../app/lib/ops'

const dbName = () => 't-' + crypto.randomUUID()

type Call = { type: 'create' | 'update'; id: string; fields?: unknown }

function recorder(failOn: Record<number, TransportError | ((call: Call) => TransportError | undefined)> = {}) {
  const calls: Call[] = []
  const t: Transport = {
    async create(item) {
      const call: Call = { type: 'create', id: item.id }
      calls.push(call)
      const f = failOn[calls.length]
      const err = typeof f === 'function' ? f(call) : f
      if (err) throw err
    },
    async update(id, fields) {
      const call: Call = { type: 'update', id, fields }
      calls.push(call)
      const f = failOn[calls.length]
      const err = typeof f === 'function' ? f(call) : f
      if (err) throw err
    },
  }
  return { t, calls }
}

test('flush sends operations in seq order and empties the queue', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  await setDone(db, 'u1', a.id, true)
  const { t, calls } = recorder()
  expect(await flush(db, t)).toBe('done')
  expect(calls.map((c) => `${c.type}:${c.id}`)).toEqual([`create:${a.id}`, `create:${b.id}`, `update:${a.id}`])
  expect(calls[2]!.fields).toMatchObject({ done: true, done_by: 'u1' })
  expect(await db.outbox.count()).toBe(0)
})

test('network error on the second op stops with offline; second and third stay', async () => {
  const db = openDb(dbName())
  await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const c = await addItem(db, 'u1', 'g1', 'shopping', 'Сыр')
  const { t, calls } = recorder({ 2: new TransportError('network') })
  expect(await flush(db, t)).toBe('offline')
  expect(calls).toHaveLength(2)
  const left = await db.outbox.orderBy('seq').toArray()
  expect(left.map((o) => o.itemId)).toEqual([b.id, c.id])
})

test('a new openDb instance with the same name sees leftover ops and flush sends them', async () => {
  const name = dbName()
  const db1 = openDb(name)
  const a = await addItem(db1, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db1, 'u1', a.id, true)
  const b = await addItem(db1, 'u1', 'g1', 'todo', 'Позвонить')
  db1.close() // app killed

  const db2 = openDb(name)
  expect(await db2.outbox.count()).toBe(3)
  const { t, calls } = recorder()
  expect(await flush(db2, t)).toBe('done')
  expect(calls.map((c) => `${c.type}:${c.id}`)).toEqual([`create:${a.id}`, `update:${a.id}`, `create:${b.id}`])
  expect(await db2.outbox.count()).toBe(0)
  expect((await db2.items.get(a.id))!.done).toBe(true)
})

test('auth error returns "auth" and keeps every operation; after re-login flush continues', async () => {
  const db = openDb(dbName())
  await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const first = recorder({ 1: new TransportError('auth') })
  expect(await flush(db, first.t)).toBe('auth')
  expect(first.calls).toHaveLength(1)
  expect(await db.outbox.count()).toBe(2)
  const second = recorder()
  expect(await flush(db, second.t)).toBe('done')
  expect(second.calls).toHaveLength(2)
  expect(await db.outbox.count()).toBe(0)
})

test('gone for group G drops G ops, items and group; other groups still get sent', async () => {
  const db = openDb(dbName())
  await db.groups.bulkPut([{ id: 'gG', name: 'G' }, { id: 'gH', name: 'H' }])
  const g1 = await addItem(db, 'u1', 'gG', 'shopping', 'Молоко')
  const h1 = await addItem(db, 'u1', 'gH', 'shopping', 'Хлеб')
  await setDone(db, 'u1', g1.id, true)
  const g2 = await addItem(db, 'u1', 'gG', 'todo', 'Позвонить')
  await db.members.put({ group: 'gG', user: 'u1' })
  const { t, calls } = recorder({ 1: new TransportError('gone') })

  expect(await flush(db, t)).toBe('done')
  // first call (create g1) was gone; remaining gG ops must not be sent
  expect(calls.map((c) => `${c.type}:${c.id}`)).toEqual([`create:${g1.id}`, `create:${h1.id}`])
  expect(await db.outbox.count()).toBe(0)
  expect(await db.items.where('group').equals('gG').count()).toBe(0)
  expect(await db.items.get(g2.id)).toBeUndefined()
  expect(await db.groups.get('gG')).toBeUndefined()
  expect(await db.members.where('group').equals('gG').count()).toBe(0)
  expect(await db.items.get(h1.id)).toBeDefined()
  expect(await db.groups.get('gH')).toBeDefined()
})

test('conflict_exists on create counts as success and the next op is sent', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const { t, calls } = recorder({ 1: new TransportError('conflict_exists') })
  expect(await flush(db, t)).toBe('done')
  expect(calls.map((c) => c.id)).toEqual([a.id, b.id])
  expect(await db.outbox.count()).toBe(0)
  expect(await db.items.get(a.id)).toBeDefined()
})

test('fatal drops only that operation and continues', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const { t, calls } = recorder({ 1: new TransportError('fatal') })
  expect(await flush(db, t)).toBe('done')
  expect(calls.map((c) => c.id)).toEqual([a.id, b.id])
  expect(await db.outbox.count()).toBe(0)
})

test('an unexpected (non-TransportError) failure is rethrown and the op is kept', async () => {
  const db = openDb(dbName())
  await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const t: Transport = {
    create: async () => { throw new Error('bug') },
    update: async () => {},
  }
  await expect(flush(db, t)).rejects.toThrow('bug')
  expect(await db.outbox.count()).toBe(1)
})

test('overlapping flush calls send each op exactly once, in seq order', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db, 'u1', a.id, true)
  await setDone(db, 'u1', a.id, false)
  const started: string[] = []
  let inFlight = 0
  let maxInFlight = 0
  const slow = async (label: string) => {
    started.push(label)
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((r) => setTimeout(r, 10))
    inFlight--
  }
  const t: Transport = {
    create: (item) => slow(`create:${item.id}`),
    update: (id, fields) => slow(`update:${id}:${JSON.stringify(fields.done)}`),
  }
  const results = await Promise.all([flush(db, t), flush(db, t), flush(db, t)])
  expect(results).toEqual(['done', 'done', 'done'])
  expect(started).toEqual([`create:${a.id}`, `update:${a.id}:true`, `update:${a.id}:false`])
  expect(maxInFlight).toBe(1)
  expect(await db.outbox.count()).toBe(0)
})

test('a flush started during a running one also sends ops added meanwhile', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const seen: string[] = []
  let first = true
  const t: Transport = {
    create: async (item) => {
      seen.push(item.id)
      if (first) {
        first = false
        await new Promise((r) => setTimeout(r, 10))
      }
    },
    update: async (id) => { seen.push(`u:${id}`) },
  }
  const p1 = flush(db, t)
  await new Promise((r) => setTimeout(r, 2))
  await setDone(db, 'u1', a.id, true)
  const p2 = flush(db, t)
  expect(await Promise.all([p1, p2])).toEqual(['done', 'done'])
  expect(seen).toEqual([a.id, `u:${a.id}`])
  expect(await db.outbox.count()).toBe(0)
})

test('fatal on a create drops its follow-up ops and the local item; other items are still sent', async () => {
  const db = openDb(dbName())
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db, 'u1', a.id, true)
  await editText(db, a.id, 'Молоко 3л')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const { t, calls } = recorder({ 1: new TransportError('fatal') })
  expect(await flush(db, t)).toBe('done')
  expect(calls.map((c) => `${c.type}:${c.id}`)).toEqual([`create:${a.id}`, `create:${b.id}`])
  expect(await db.items.get(a.id)).toBeUndefined()
  expect(await db.items.get(b.id)).toBeDefined()
  expect(await db.outbox.count()).toBe(0)
})
