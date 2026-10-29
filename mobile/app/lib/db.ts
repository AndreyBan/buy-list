import Dexie, { type Table } from 'dexie'
import type { Item } from './view'

export type Op =
  | { seq?: number; kind: 'create'; itemId: string; group: string; item: Item }
  // `group` is local-only (used to purge a group that is gone); it must never be sent to the server.
  | { seq?: number; kind: 'patch'; itemId: string; group: string; fields: Partial<Item> }

export type GroupRow = { id: string; name?: string; [k: string]: unknown }
export type MemberRow = { group: string; user: string; [k: string]: unknown }
export type VoiceJobRow = { opId: string; group: string; [k: string]: unknown }
export type MetaRow = { key: string; value: unknown }

export class BuylistDB extends Dexie {
  items!: Table<Item, string>
  groups!: Table<GroupRow, string>
  members!: Table<MemberRow, [string, string]>
  outbox!: Table<Op, number>
  voiceJobs!: Table<VoiceJobRow, string>
  meta!: Table<MetaRow, string>

  constructor(name: string) {
    super(name)
    this.version(1).stores({
      items: 'id, group, [group+list], updated',
      groups: 'id',
      members: '[group+user]',
      outbox: '++seq, itemId, group',
      voiceJobs: 'opId, group',
      meta: 'key',
    })
  }
}

export function openDb(name = 'buylist'): BuylistDB {
  return new BuylistDB(name)
}
