import type { BuylistDB, Op } from './db'
import type { Item } from './view'

export interface Transport {
  create(item: Item): Promise<void>
  update(id: string, fields: Partial<Item>): Promise<void>
}

export type TransportErrorKind = 'network' | 'auth' | 'gone' | 'conflict_exists' | 'fatal'

export class TransportError extends Error {
  constructor(public kind: TransportErrorKind, message?: string) {
    super(message ?? kind)
    this.name = 'TransportError'
  }
}

/** Removes a group the user can no longer access: its queued ops, items, members and the group row. */
async function purgeGroup(db: BuylistDB, group: string): Promise<void> {
  await db.transaction('rw', db.outbox, db.items, db.members, db.groups, async () => {
    await db.outbox.where('group').equals(group).delete()
    await db.items.where('group').equals(group).delete()
    await db.members.where('group').equals(group).delete()
    await db.groups.delete(group)
  })
}

async function send(t: Transport, op: Op): Promise<void> {
  if (op.kind === 'create') await t.create(op.item)
  else await t.update(op.itemId, op.fields)
}

/**
 * Sends queued operations in `seq` order. An op leaves the queue only after the server accepted it
 * (or the failure is final), so a killed app or a lost connection never loses edits.
 */
export async function flush(db: BuylistDB, t: Transport): Promise<'done' | 'offline' | 'auth'> {
  for (;;) {
    const op = await db.outbox.orderBy('seq').first()
    if (!op) return 'done'
    try {
      await send(t, op)
    } catch (e) {
      if (!(e instanceof TransportError)) throw e
      if (e.kind === 'network') return 'offline'
      if (e.kind === 'auth') return 'auth'
      if (e.kind === 'gone') {
        await purgeGroup(db, op.group)
        continue
      }
      // conflict_exists (create already stored: reply was lost) and fatal (unsendable) both leave the queue.
    }
    await db.outbox.delete(op.seq!)
  }
}
