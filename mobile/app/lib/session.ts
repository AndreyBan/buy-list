import { pb } from './api'
import { openDb, type BuylistDB } from './db'
import { syncLoop, type SyncLoop } from './transport'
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
    },
    onError: (e) => console.error('sync job failed', e),
  })
  return loop.start()
}
