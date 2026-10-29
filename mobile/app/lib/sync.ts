import type { BuylistDB } from './db'
import type { Item } from './view'

const CURSOR_KEY = 'cursor'

export async function getCursor(db: BuylistDB): Promise<string | null> {
  const row = await db.meta.get(CURSOR_KEY)
  return typeof row?.value === 'string' ? row.value : null
}

export async function setCursor(db: BuylistDB, updated: string): Promise<void> {
  await db.meta.put({ key: CURSOR_KEY, value: updated })
}

/**
 * Writes server records over the local copy, except fields with an unsent local patch (the local value
 * wins until the queue is flushed) and items whose create has not been sent yet.
 */
export async function applyRemote(db: BuylistDB, records: Item[]): Promise<void> {
  if (!records.length) return
  await db.transaction('rw', db.items, db.outbox, async () => {
    const ops = await db.outbox.orderBy('seq').toArray()
    const pendingCreate = new Set<string>()
    const pendingFields = new Map<string, Partial<Item>>()
    for (const op of ops) {
      if (op.kind === 'create') pendingCreate.add(op.itemId)
      else pendingFields.set(op.itemId, { ...pendingFields.get(op.itemId), ...op.fields })
    }
    const out: Item[] = []
    for (const rec of records) {
      if (pendingCreate.has(rec.id)) continue
      const local = pendingFields.get(rec.id)
      out.push(local ? { ...rec, ...local } : rec)
    }
    await db.items.bulkPut(out)
  })
}
