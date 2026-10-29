import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { openDb, type BuylistDB } from '../app/lib/db'
import { flush, type Transport } from '../app/lib/outbox'
import { addItem, editText, setDone } from '../app/lib/ops'
import { applyRemote, getCursor, setCursor } from '../app/lib/sync'
import type { Item } from '../app/lib/view'

let db: BuylistDB
beforeEach(() => {
  db = openDb('t-' + crypto.randomUUID())
})

const okTransport: Transport = { create: async () => {}, update: async () => {} }

function remoteOf(local: Item, p: Partial<Item>): Item {
  return { ...local, updated: '2026-02-01 10:00:00.000Z', ...p }
}

test('pending local setDone survives a stale remote; other fields update', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await flush(db, okTransport) // create delivered
  await setDone(db, 'u1', a.id, true) // pending patch
  const local = (await db.items.get(a.id))!

  await applyRemote(db, [remoteOf(local, { done: false, done_by: '', done_at: '', text: 'Молоко 3л', category: 'Молочное и яйца' })])
  const merged = (await db.items.get(a.id))!
  expect(merged.done).toBe(true)
  expect(merged.done_by).toBe('u1')
  expect(merged.text).toBe('Молоко 3л')
  expect(merged.category).toBe('Молочное и яйца')
  expect(merged.updated).toBe('2026-02-01 10:00:00.000Z')

  // after the queue is sent the same remote applies in full
  await flush(db, okTransport)
  await applyRemote(db, [remoteOf(local, { done: false, done_by: '', done_at: '', text: 'Молоко 3л' })])
  const after = (await db.items.get(a.id))!
  expect(after.done).toBe(false)
  expect(after.text).toBe('Молоко 3л')
})

test('later pending patch for the same field wins and unrelated fields still come from remote', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  await flush(db, okTransport)
  await editText(db, a.id, 'Хлеб белый')
  const local = (await db.items.get(a.id))!
  await applyRemote(db, [remoteOf(local, { text: 'Хлеб ржаной', qty: '2' })])
  const merged = (await db.items.get(a.id))!
  expect(merged.text).toBe('Хлеб белый')
  expect(merged.qty).toBe('2')
})

test('an item with a pending create is not overwritten', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Сыр')
  await applyRemote(db, [remoteOf(a, { text: 'чужой текст', done: true })])
  expect(await db.items.get(a.id)).toEqual(a)
})

test('unknown remote items are inserted; deleted remote items are stored with deleted=true', async () => {
  const base = await addItem(db, 'u1', 'g1', 'shopping', 'Чай')
  await flush(db, okTransport)
  const fresh = remoteOf(base, { id: 'abcdefghij12345', text: 'Кофе' })
  const gone = remoteOf(base, { deleted: true })
  await applyRemote(db, [fresh, gone])
  expect(await db.items.get('abcdefghij12345')).toEqual(fresh)
  expect((await db.items.get(base.id))!.deleted).toBe(true)
})

test('applyRemote with no records is a no-op', async () => {
  await applyRemote(db, [])
  expect(await db.items.count()).toBe(0)
})

test('cursor round-trips through meta; null when unset', async () => {
  expect(await getCursor(db)).toBeNull()
  await setCursor(db, '2026-02-01 10:00:00.000Z')
  expect(await getCursor(db)).toBe('2026-02-01 10:00:00.000Z')
  await setCursor(db, '2026-03-01 10:00:00.000Z')
  expect(await getCursor(db)).toBe('2026-03-01 10:00:00.000Z')
})
