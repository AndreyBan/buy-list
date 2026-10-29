import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { openDb, type BuylistDB, type Op } from '../app/lib/db'
import { addItem, clearDone, editText, removeItem, restoreItem, restoreMany, setDone } from '../app/lib/ops'

let db: BuylistDB
beforeEach(() => {
  db = openDb('t-' + crypto.randomUUID())
})

const allOps = (): Promise<Op[]> => db.outbox.orderBy('seq').toArray()

test('addItem creates a text item with a create op in the same step', async () => {
  const it = await addItem(db, 'u1', 'g1', 'shopping', '  Молоко ')
  expect(it).toMatchObject({
    group: 'g1', list: 'shopping', text: 'Молоко', category: '', source: 'text',
    created_by: 'u1', done: false, deleted: false,
  })
  expect(it.id).toMatch(/^[a-z0-9]{15}$/)
  expect(await db.items.get(it.id)).toEqual(it)
  const ops = await allOps()
  expect(ops).toHaveLength(1)
  expect(ops[0]).toMatchObject({ kind: 'create', itemId: it.id, group: 'g1' })
  expect((ops[0] as Extract<Op, { kind: 'create' }>).item).toEqual(it)
})

test('addItem twice with "Молоко" / "молоко!" yields one item and one op', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'молоко!')
  expect(b.id).toBe(a.id)
  expect(await db.items.count()).toBe(1)
  expect(await db.outbox.count()).toBe(1)
})

test('addItem does not treat a same-text item in another list, group or deleted as a duplicate', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const other = await addItem(db, 'u1', 'g1', 'todo', 'Хлеб')
  const otherGroup = await addItem(db, 'u1', 'g2', 'shopping', 'Хлеб')
  expect(new Set([a.id, other.id, otherGroup.id]).size).toBe(3)
  await removeItem(db, a.id)
  const again = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  expect(again.id).not.toBe(a.id)
})

test('addItem on a done duplicate makes it undone with a patch in the queue', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db, 'u1', a.id, true)
  const b = await addItem(db, 'u2', 'g1', 'shopping', 'молоко')
  expect(b.id).toBe(a.id)
  expect(b.done).toBe(false)
  expect((await db.items.get(a.id))!.done).toBe(false)
  const ops = await allOps()
  expect(ops.map((o) => o.kind)).toEqual(['create', 'patch', 'patch'])
  expect(ops[2]).toMatchObject({ kind: 'patch', itemId: a.id, group: 'g1', fields: { done: false } })
})

test('setDone(true) sets done_by/done_at locally and in the patch; false sends only done:false', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Сыр')
  await setDone(db, 'u2', a.id, true)
  const local = (await db.items.get(a.id))!
  expect(local.done).toBe(true)
  expect(local.done_by).toBe('u2')
  expect(Number.isNaN(Date.parse(local.done_at))).toBe(false)
  await setDone(db, 'u2', a.id, false)
  expect((await db.items.get(a.id))!.done).toBe(false)
  const ops = await allOps()
  expect(ops[1]).toMatchObject({
    kind: 'patch', fields: { done: true, done_by: 'u2', done_at: local.done_at },
  })
  expect((ops[2] as Extract<Op, { kind: 'patch' }>).fields).toEqual({ done: false })
})

test('editText, removeItem and restoreItem update the item and enqueue patches', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Сыр')
  await editText(db, a.id, ' Сыр твёрдый ')
  await removeItem(db, a.id)
  expect((await db.items.get(a.id))).toMatchObject({ text: 'Сыр твёрдый', deleted: true })
  await restoreItem(db, a.id)
  expect((await db.items.get(a.id))!.deleted).toBe(false)
  const fields = (await allOps()).slice(1).map((o) => (o as Extract<Op, { kind: 'patch' }>).fields)
  expect(fields).toEqual([{ text: 'Сыр твёрдый' }, { deleted: true }, { deleted: false }])
})

test('operations on a missing item do nothing', async () => {
  await setDone(db, 'u1', 'nope', true)
  await editText(db, 'nope', 'x')
  await removeItem(db, 'nope')
  await restoreItem(db, 'nope')
  expect(await db.outbox.count()).toBe(0)
})

test('clearDone marks only done items of the given list and returns their ids; restoreMany brings them back', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  const b = await addItem(db, 'u1', 'g1', 'shopping', 'Хлеб')
  const c = await addItem(db, 'u1', 'g1', 'shopping', 'Сыр')
  const t = await addItem(db, 'u1', 'g1', 'todo', 'Позвонить')
  const g2 = await addItem(db, 'u1', 'g2', 'shopping', 'Чай')
  for (const x of [a, b, t, g2]) await setDone(db, 'u1', x.id, true)
  const before = await db.outbox.count()

  const ids = await clearDone(db, 'g1', 'shopping')
  expect(ids.sort()).toEqual([a.id, b.id].sort())
  expect((await db.items.get(a.id))!.deleted).toBe(true)
  expect((await db.items.get(b.id))!.deleted).toBe(true)
  expect((await db.items.get(c.id))!.deleted).toBe(false)
  expect((await db.items.get(t.id))!.deleted).toBe(false)
  expect((await db.items.get(g2.id))!.deleted).toBe(false)
  expect(await db.outbox.count()).toBe(before + 2)

  await restoreMany(db, ids)
  expect((await db.items.get(a.id))!.deleted).toBe(false)
  expect((await db.items.get(b.id))!.deleted).toBe(false)
  expect(await db.outbox.count()).toBe(before + 4)
})

test('no op ever carries "group" in patch fields (server rejects it)', async () => {
  const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
  await setDone(db, 'u1', a.id, true)
  await editText(db, a.id, 'Молоко 3л')
  await removeItem(db, a.id)
  await restoreItem(db, a.id)
  await setDone(db, 'u1', a.id, true)
  const ids = await clearDone(db, 'g1', 'shopping')
  await restoreMany(db, ids)
  await addItem(db, 'u1', 'g1', 'shopping', 'молоко')
  const patches = (await allOps()).filter((o) => o.kind === 'patch') as Extract<Op, { kind: 'patch' }>[]
  expect(patches.length).toBeGreaterThan(5)
  for (const p of patches) {
    expect(p.fields).not.toHaveProperty('group')
    expect(p.group).toBe('g1')
  }
})
