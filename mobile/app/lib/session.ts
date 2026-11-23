import { useRuntimeConfig } from '#imports'
import { pb } from './api'
import { openDb, type BuylistDB } from './db'
import { syncLoop, type SyncLoop } from './transport'
import { clearUserPrefs } from './prefs'
import { push } from './push'
import { deviceCalendar } from './deviceCalendar'
import { flushVoice, n8nSend, stopVoice } from './voiceQueue'
import { useUi } from '../stores/ui'

let db: BuylistDB | undefined
let loop: SyncLoop | undefined

/** The app-wide local database (opened on first use). */
export function getDb(): BuylistDB {
  return (db ??= openDb())
}

/** Starts (or restarts, e.g. after signing in again) pull, realtime and flush for the signed-in user. */
export function startSession(): Promise<void> {
  loop ??= syncLoop(pb, getDb(), {
    onAuth: () => {
      useUi().needLogin = true
      void push.disable().catch(() => {})
      void deviceCalendar.pause().catch(() => {})
    },
    onError: (e) => console.error('sync job failed', e),
    // Voice jobs are retried on the same triggers as the outbox (timer, network back, resume, sign-in).
    onTrigger: () => {
      void flushVoiceJobs()
      if (!useUi().needLogin) {
        void push.sync().catch(() => {})
        void deviceCalendar.sync().catch(() => {})
      }
    },
  })
  return loop.start()
}

/** Pulls everything and flushes the queue now (e.g. after a rename or leaving a group). No-op before the session started. */
export async function syncNow(): Promise<void> {
  if (!loop) return
  await loop.syncNow()
  if (!useUi().needLogin) void deviceCalendar.sync().catch(() => {})
}

/**
 * Sends the queued voice jobs to n8n. Single-flight (see flushVoice); when n8n took something, pulls right away,
 * so the new items show up even if realtime is down.
 */
export async function flushVoiceJobs(): Promise<void> {
  const send = n8nSend(`${useRuntimeConfig().public.n8nAppUrl}/webhook/buylist-app`, () => pb.authStore.token)
  let accepted = false
  await flushVoice(getDb(), async (job) => {
    const res = await send(job)
    if (res.status >= 200 && res.status < 300) accepted = true
    return res
  }).catch((e) => console.error('voice flush failed', e))
  if (accepted) await syncNow()
}

/**
 * Signs out for good: the next sign-in (maybe another person) starts from nothing. Order matters. First everything
 * that can still send is stopped and awaited, so no queued job can run later with another user's token; only then
 * is the token dropped and the database deleted. Never resolves early: the caller shows the login screen after it.
 */
export async function endSession(): Promise<void> {
  const old = getDb()
  try {
    const disablePush = push.disable().catch(() => {})
    await loop?.shutdown()
    await stopVoice(old)
    await deviceCalendar.pause().catch(() => {})
    await disablePush
    pb.authStore.clear()
    await old.delete()
  } finally {
    db = undefined
    loop = undefined
    clearUserPrefs()
    useUi().reset()
  }
}
