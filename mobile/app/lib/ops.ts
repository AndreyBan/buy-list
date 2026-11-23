import { newId } from './ids'
import { normalizeKey } from './normalize'
import type { BuylistDB, Op } from './db'
import type { Item } from './view'

type Fields = Partial<Item>

/** PocketBase-style timestamp ("YYYY-MM-DD HH:mm:ss.SSSZ"), so local and server `created` sort together. */
const pbNow = () => new Date().toISOString().replace('T', ' ')

/** Applies `fields` to the local item and queues a patch. Must run inside a transaction on items+outbox. */
async function patchItem(db: BuylistDB, id: string, fields: Fields): Promise<Item | undefined> {
  const item = await db.items.get(id)
  if (!item) return undefined
  const next = { ...item, ...fields }
  await db.items.put(next)
  // `group` is deliberately not in `fields`: the server rejects updates that set it.
  await db.outbox.add({ kind: 'patch', itemId: id, group: item.group, fields })
  return next
}

const tx = <T>(db: BuylistDB, fn: () => Promise<T>) => db.transaction('rw', db.items, db.outbox, fn)

function doneFields(me: string, done: boolean): Fields {
  // Un-marking sends only {done:false}: the server leaves done_by/done_at as they are.
  return done ? { done: true, done_by: me, done_at: new Date().toISOString() } : { done: false }
}

export function setDone(db: BuylistDB, me: string, id: string, done: boolean): Promise<void> {
  return tx(db, async () => {
    await patchItem(db, id, doneFields(me, done))
  })
}

export function addItem(db: BuylistDB, me: string, group: string, list: Item['list'], text: string): Promise<Item> {
  const clean = text.trim()
  const key = normalizeKey(clean)
  return tx(db, async () => {
    const same = await db.items.where('[group+list]').equals([group, list]).toArray()
    const dup = same.find((i) => !i.deleted && normalizeKey(i.text) === key)
    if (dup) {
      if (!dup.done) return dup
      return (await patchItem(db, dup.id, doneFields(me, false)))!
    }
    const now = pbNow()
    const item: Item = {
      id: newId(), group, list, text: clean, qty: '', category: '', done: false, done_by: '', done_at: '',
      created_by: me, source: 'text', deleted: false, created: now, updated: now,
    }
    await db.items.add(item)
    const op: Op = { kind: 'create', itemId: item.id, group, item }
    await db.outbox.add(op)
    return item
  })
}

export function editText(db: BuylistDB, id: string, text: string): Promise<void> {
  return tx(db, async () => {
    await patchItem(db, id, { text: text.trim() })
  })
}

export function removeItem(db: BuylistDB, id: string): Promise<void> {
  return tx(db, async () => {
    await patchItem(db, id, { deleted: true })
  })
}

export function restoreItem(db: BuylistDB, id: string): Promise<void> {
  return tx(db, async () => {
    await patchItem(db, id, { deleted: false })
  })
}

/** Soft-deletes the done items of one list; returns their ids so the caller can offer "Undo". */
export function clearDone(db: BuylistDB, group: string, list: Item['list']): Promise<string[]> {
  return clearItems(db, group, list, true)
}

/** Soft-deletes all active items of one list and returns their ids for undo. */
export function clearList(db: BuylistDB, group: string, list: Item['list']): Promise<string[]> {
  return clearItems(db, group, list, false)
}

function clearItems(db: BuylistDB, group: string, list: Item['list'], onlyDone: boolean): Promise<string[]> {
  return tx(db, async () => {
    const same = await db.items.where('[group+list]').equals([group, list]).toArray()
    const ids = same.filter((i) => !i.deleted && (!onlyDone || i.done)).map((i) => i.id)
    for (const id of ids) await patchItem(db, id, { deleted: true })
    return ids
  })
}

export function restoreMany(db: BuylistDB, ids: string[]): Promise<void> {
  return tx(db, async () => {
    for (const id of ids) await patchItem(db, id, { deleted: false })
  })
}
