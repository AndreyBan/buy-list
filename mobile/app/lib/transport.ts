import { ClientResponseError } from 'pocketbase'
import type PocketBase from 'pocketbase'
import type { RecordModel, RecordSubscription } from 'pocketbase'
import { App } from '@capacitor/app'
import { Network } from '@capacitor/network'
import type { BuylistDB, GroupRow } from './db'
import { flush, purgeGroup, TransportError, type Transport } from './outbox'
import { applyRemote, getCursor, setCursor } from './sync'
import type { Item } from './view'

// ---------------------------------------------------------------------------------------------------
// Transport: outbox operations -> PocketBase records, with SDK errors mapped to TransportError kinds.
// ---------------------------------------------------------------------------------------------------

export interface PbTransportOptions {
  /** Group of a locally known item; needed to tell "item is missing" from "group is gone" on a 404. */
  groupOf?: (itemId: string) => Promise<string | undefined>
}

const isRetryLater = (e: ClientResponseError) => e.status === 0 || e.status >= 500 || e.status === 408 || e.status === 429

function asResponseError(e: unknown): ClientResponseError {
  if (e instanceof ClientResponseError) return e
  throw e // not an SDK error: a bug, let it surface
}

/** Errors that mean "try again later" or "sign in again", shared by every call. Returns normally for other statuses. */
function throwIfTransient(e: ClientResponseError): void {
  if (isRetryLater(e)) throw new TransportError('network', e.message)
  if (e.status === 401) throw new TransportError('auth', e.message)
}

/**
 * Collection requests made with an expired or invalid token are treated as guest requests and fail with
 * 400/403/404, not 401. Before concluding "access lost" we therefore make sure the token still works;
 * otherwise a stale token would make the app drop the queued operations of every group.
 */
async function ensureSignedIn(pb: PocketBase): Promise<void> {
  try {
    await pb.collection('users').authRefresh()
  } catch (e) {
    const err = asResponseError(e)
    if (isRetryLater(err)) throw new TransportError('network', err.message)
    throw new TransportError('auth', err.message)
  }
}

/** True when the group is no longer readable by this user. */
async function groupIsGone(pb: PocketBase, group: string): Promise<boolean> {
  try {
    await pb.collection('groups').getOne(group)
    return false
  } catch (e) {
    const err = asResponseError(e)
    throwIfTransient(err)
    return err.status === 403 || err.status === 404
  }
}

const isIdNotUnique = (e: ClientResponseError) => e.response?.data?.id?.code === 'validation_not_unique'

export function pbTransport(pb: PocketBase, opts: PbTransportOptions = {}): Transport {
  return {
    async create(item: Item) {
      try {
        await pb.collection('items').create(item)
      } catch (e) {
        const err = asResponseError(e)
        throwIfTransient(err)
        if (err.status === 400) {
          // The server stored the item but the reply was lost: the retry hits the unique id. That is success.
          if (isIdNotUnique(err)) throw new TransportError('conflict_exists', err.message)
          // A create rule failure (no longer a member) is also a plain 400 without field errors.
          if (Object.keys(err.response?.data ?? {}).length === 0) {
            await ensureSignedIn(pb)
            if (await groupIsGone(pb, item.group)) throw new TransportError('gone', err.message)
          }
        }
        if (err.status === 403) {
          await ensureSignedIn(pb)
          throw new TransportError('gone', err.message)
        }
        throw new TransportError('fatal', err.message)
      }
    },

    async update(id: string, fields: Partial<Item>) {
      try {
        // `fields` never contains `group` (the server rejects it); it is passed through untouched.
        await pb.collection('items').update(id, fields)
      } catch (e) {
        const err = asResponseError(e)
        throwIfTransient(err)
        if (err.status === 403) {
          await ensureSignedIn(pb)
          throw new TransportError('gone', err.message)
        }
        if (err.status === 404) {
          await ensureSignedIn(pb)
          const group = await opts.groupOf?.(id)
          if (group && (await groupIsGone(pb, group))) throw new TransportError('gone', err.message)
        }
        throw new TransportError('fatal', err.message)
      }
    },
  }
}

/**
 * Gives every SDK request a deadline. Jobs run one after another, so a request that never answers (half-open
 * mobile socket, captive portal) would block all later syncing; an aborted request maps to status 0 -> `network`.
 */
export function withRequestTimeout(pb: PocketBase, ms = 20_000): PocketBase {
  pb.beforeSend = (url, options) => {
    if (!options.signal) options.signal = AbortSignal.timeout(ms)
    return { url, options }
  }
  return pb
}

// ---------------------------------------------------------------------------------------------------
// Sync loop: pull + realtime + flush, all run one after another through a single job queue (R9).
// ---------------------------------------------------------------------------------------------------

export interface SyncHooks {
  /** The server rejected our token (flush or pull). */
  onAuth?: () => void
  /** Unexpected (non-transport) failure of a job; the loop keeps running. */
  onError?: (e: unknown) => void
  /** Registers "something changed on the device" triggers (network back, app resumed); returns the cleanup. */
  deviceEvents?: (fire: () => void) => () => void
  /** Fired on every trigger that means "try sending again" (start, timer, network back, app resumed); not awaited. */
  onTrigger?: () => void
  /** false disables the PocketBase realtime subscriptions (tests). */
  realtime?: boolean
  debounceMs?: number
  intervalMs?: number
}

export interface SyncLoop {
  /** (Re)starts the loop and resolves when the first pull + flush finished. Never rejects. */
  start(): Promise<void>
  stop(): void
  /**
   * Stops the loop for good and resolves once the job that is running has settled. Jobs that were queued but have
   * not started are dropped, so nothing touches the database or the token after this resolves (sign-out).
   */
  shutdown(): Promise<void>
  /** Queues a pull of groups, members and items and then a flush; resolves when both are done. */
  syncNow(): Promise<void>
  /** Queues a flush (coalesced with an already queued one). */
  flushSoon(): Promise<void>
}

const ITEM_KEYS = ['id', 'group', 'list', 'text', 'qty', 'category', 'done', 'done_by', 'done_at', 'created_by', 'source', 'deleted', 'created', 'updated'] as const

function toItem(rec: RecordModel): Item {
  const out: Record<string, unknown> = {}
  for (const k of ITEM_KEYS) out[k] = rec[k]
  return out as unknown as Item
}

const toGroup = (rec: RecordModel): GroupRow => ({ id: rec.id, name: rec.name, owner: rec.owner, is_personal: rec.is_personal })

const defaultDeviceEvents = (fire: () => void) => {
  const handles = [
    Network.addListener('networkStatusChange', (s) => {
      if (s.connected) fire()
    }),
    App.addListener('resume', fire),
  ]
  return () => handles.forEach((h) => h.then((x) => x.remove()).catch(() => {}))
}

export function syncLoop(pb: PocketBase, db: BuylistDB, hooks: SyncHooks = {}): SyncLoop {
  const transport = pbTransport(pb, { groupOf: async (id) => (await db.items.get(id))?.group })
  const debounceMs = hooks.debounceMs ?? 300
  const intervalMs = hooks.intervalMs ?? 30_000

  // One chain of jobs; each job starts only after the previous one settled.
  let chain: Promise<unknown> = Promise.resolve()
  const queued = new Map<string, Promise<void>>() // coalescing of jobs that did not start yet
  let closed = false // set by shutdown(): queued jobs are skipped

  function enqueue(job: () => Promise<void>, key?: string): Promise<void> {
    if (closed) return Promise.resolve()
    if (key) {
      const waiting = queued.get(key)
      if (waiting) return waiting
    }
    const p = chain.then(async () => {
      if (key) queued.delete(key)
      if (closed) return
      try {
        await job()
      } catch (e) {
        hooks.onError?.(e)
      }
    })
    chain = p
    if (key) queued.set(key, p)
    return p
  }

  const authFailed = () => hooks.onAuth?.()

  async function pull(withMembers: boolean, refreshToken: boolean): Promise<void> {
    // A token that looks expired on this device's clock is only a reason to ask the server (authRefresh):
    // offline we must stay silent, the login screen cannot be completed without a connection.
    if (refreshToken || !pb.authStore.isValid) {
      try {
        await ensureSignedIn(pb)
      } catch (e) {
        if (e instanceof TransportError && e.kind === 'auth') authFailed()
        else if (!(e instanceof TransportError)) throw e
        return
      }
    }
    try {
      await pullOnce(withMembers)
    } catch (e) {
      if (e instanceof ClientResponseError) {
        if (e.status === 401) authFailed()
        return // offline or server trouble: the next trigger retries
      }
      throw e
    }
  }

  async function pullOnce(withMembers: boolean): Promise<void> {
    const remoteGroups = await pb.collection('groups').getFullList({ sort: 'created' })
    const known = new Set((await db.groups.toArray()).map((g) => g.id))
    const fresh = remoteGroups.filter((g) => !known.has(g.id))

    // Items first, groups after: a failure here leaves the new groups "unknown" so they are fully pulled next time.
    const cursor = await getCursor(db)
    const items: Item[] = (
      await pb.collection('items').getFullList({ sort: 'updated', ...(cursor ? { filter: pb.filter('updated >= {:c}', { c: cursor }) } : {}) })
    ).map(toItem)
    if (cursor) {
      // Items of a group we just joined are older than the cursor.
      for (const g of fresh) {
        const all = await pb.collection('items').getFullList({ sort: 'updated', filter: pb.filter('group = {:g}', { g: g.id }) })
        items.push(...all.map(toItem))
      }
    }
    await applyRemote(db, items)
    const newest = items.reduce((m, i) => (i.updated > m ? i.updated : m), cursor ?? '')
    if (newest && newest !== cursor) await setCursor(db, newest)

    // A token that is rejected as a guest sees no groups at all; never read that as "removed from everything".
    if (remoteGroups.length > 0) {
      const ids = new Set(remoteGroups.map((g) => g.id))
      for (const id of known) if (!ids.has(id)) await purgeGroup(db, id)
      await db.groups.bulkPut(remoteGroups.map(toGroup))
    }

    if (withMembers || fresh.length > 0) {
      for (const g of remoteGroups) await pullMembers(g.id)
    }
  }

  async function pullMembers(group: string): Promise<void> {
    let res: { members?: Array<{ id: string; name: string; email: string; color: string; isOwner: boolean }> }
    try {
      res = await pb.send(`/api/buylist/groups/${group}/members`, { method: 'GET' })
    } catch (e) {
      if (e instanceof ClientResponseError) return
      throw e
    }
    const rows = (res.members ?? []).map((m) => ({ group, user: m.id, name: m.name, email: m.email, color: m.color, isOwner: m.isOwner }))
    await db.transaction('rw', db.members, async () => {
      await db.members.where('group').equals(group).delete()
      await db.members.bulkPut(rows)
    })
  }

  async function flushJob(): Promise<void> {
    if ((await flush(db, transport)) === 'auth') authFailed()
  }

  // --- triggers -----------------------------------------------------------------------------------
  const pullFull = () => enqueue(() => pull(true, true), 'pull-full')
  const pullLight = () => enqueue(() => pull(false, false), 'pull-light')
  const flushSoon = () => enqueue(flushJob, 'flush')
  const syncNow = async () => {
    await pullFull()
    await flushSoon()
  }

  let running = false
  let generation = 0 // a subscription that resolves after stop()/restart belongs to an old run and is dropped
  let timer: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let cleanups: Array<() => void> = []
  let cleanupsRealtime: Array<() => void> = []

  const onQueueChange = () => {
    clearTimeout(debounce)
    debounce = setTimeout(() => void flushSoon(), debounceMs)
  }

  function onItemEvent(e: RecordSubscription<RecordModel>) {
    void enqueue(async () => {
      if (e.action === 'delete') await db.items.delete(e.record.id)
      else await applyRemote(db, [toItem(e.record)])
    })
  }

  function onGroupEvent(e: RecordSubscription<RecordModel>) {
    void enqueue(async () => {
      if (e.action === 'delete') await purgeGroup(db, e.record.id)
      else await db.groups.put(toGroup(e.record))
    })
  }

  let pendingSubscribes = 0

  function subscribeRealtime() {
    const mine = generation
    const keep = (unsub: () => Promise<void>) => {
      if (running && mine === generation) cleanupsRealtime.push(() => void unsub())
      else void unsub()
    }
    const track = (p: Promise<() => Promise<void>>) => {
      pendingSubscribes++
      p.then(keep)
        .catch(() => {}) // offline at start: the SDK does not retry a first failed connect, ensureRealtime() does
        .finally(() => pendingSubscribes--)
    }
    const watch = (name: string, cb: (e: RecordSubscription<RecordModel>) => void) => track(pb.collection(name).subscribe('*', cb))
    watch('items', onItemEvent)
    watch('groups', onGroupEvent)
    // Joining, leaving or being removed changes which groups and items we may see: pull everything.
    watch('memberships', () => void pullFull().then(flushSoon))
    // Events are not replayed after a reconnect, so catch up with a pull.
    track(pb.realtime.subscribe('PB_CONNECT', () => void pullFull()))
  }

  function dropRealtime() {
    for (const c of cleanupsRealtime) c()
    cleanupsRealtime = []
    // Subscriptions whose connect failed have no unsubscribe handle but still hold their listeners.
    for (const name of ['items', 'groups', 'memberships']) pb.collection(name).unsubscribe('*').catch(() => {})
    pb.realtime.unsubscribe('PB_CONNECT').catch(() => {})
  }

  /** Called on every trigger: reconnects realtime when it is not up (e.g. the app was started without signal). */
  function ensureRealtime() {
    if (!running || hooks.realtime === false || pendingSubscribes > 0 || pb.realtime.isConnected) return
    dropRealtime()
    subscribeRealtime()
  }

  function stop() {
    running = false
    generation++
    clearInterval(timer)
    clearTimeout(debounce)
    db.outbox.hook('creating').unsubscribe(onQueueChange)
    for (const c of cleanups) c()
    cleanups = []
    if (hooks.realtime !== false) dropRealtime()
  }

  async function shutdown(): Promise<void> {
    closed = true
    stop()
    await chain // never rejects: every job's error goes to hooks.onError
  }

  async function start(): Promise<void> {
    stop()
    closed = false
    running = true
    db.outbox.hook('creating', onQueueChange)
    timer = setInterval(() => {
      ensureRealtime()
      void pullLight()
      void flushSoon()
      hooks.onTrigger?.()
    }, intervalMs)
    cleanups.push(
      (hooks.deviceEvents ?? defaultDeviceEvents)(() => {
        ensureRealtime()
        void syncNow()
        hooks.onTrigger?.()
      }),
    )
    if (hooks.realtime !== false) subscribeRealtime()
    hooks.onTrigger?.()
    await syncNow()
  }

  return { start, stop, shutdown, syncNow, flushSoon }
}
