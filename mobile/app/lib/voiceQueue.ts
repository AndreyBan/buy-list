import type { BuylistDB } from './db'
import { newId } from './ids'
import { useUi } from '../stores/ui'
import type { VoiceResult } from './voice'

export type VoiceJob = {
  opId: string
  group: string
  payload: VoiceResult
  /** 'sending' shows «Разбираю…», 'waiting' shows «Ждёт сети…». Jobs the server refused for good are deleted, not kept as 'failed'. */
  state: 'sending' | 'waiting' | 'failed'
  createdAt: number
}

/** The answer to one send; a thrown error means "no answer" (offline, timeout). */
export type VoiceSend = (job: VoiceJob) => Promise<{ status: number }>

const REJECTED_TEXT = 'Не понял, повтори, пожалуйста'
const REQUEST_TIMEOUT_MS = 30_000 // transcription is slower than a plain request

/** Stores a recording / recognised text until n8n has taken it. The opId makes retries idempotent on the server. */
export async function enqueueVoice(db: BuylistDB, group: string, payload: VoiceResult): Promise<VoiceJob> {
  const job: VoiceJob = { opId: newId(), group, payload, state: 'sending', createdAt: Date.now() }
  await db.voiceJobs.put(job)
  return job
}

const running = new WeakMap<BuylistDB, Promise<void>>()
const stopped = new WeakSet<BuylistDB>()

async function run(db: BuylistDB, send: VoiceSend): Promise<void> {
  const ui = useUi()
  const jobs = (await db.voiceJobs.toArray()).sort((a, b) => a.createdAt - b.createdAt)
  for (const [i, job] of jobs.entries()) {
    if (stopped.has(db)) return
    await db.voiceJobs.update(job.opId, { state: 'sending' })
    let status = 0
    try {
      status = (await send(job)).status
    } catch {
      status = 0 // network error, request timeout
    }
    if (stopped.has(db)) return // signed out meanwhile: the answer belongs to the old session
    if (status >= 200 && status < 300) {
      await db.voiceJobs.delete(job.opId) // the items arrive through realtime / the next pull
      continue
    }
    const retryLater = status === 0 || status === 408 || status === 429 || status >= 500
    if (status === 401 || retryLater) {
      if (status === 401) ui.needLogin = true
      // Nothing behind this job can succeed now either: stop, and show every pending job as waiting.
      for (const rest of jobs.slice(i)) await db.voiceJobs.update(rest.opId, { state: 'waiting' })
      return
    }
    // The server understood the request and refuses it (400 bad_request, 422 parse_failed...): resending cannot help.
    await db.voiceJobs.delete(job.opId)
    ui.snackbar = { text: REJECTED_TEXT }
  }
}

/**
 * Sends the queued jobs, oldest first, one at a time. 2xx removes a job; a network error, timeout, 5xx
 * (incl. 502 upstream_unavailable), 408 or 429 keeps it as 'waiting'; 401 keeps it and asks for login;
 * any other 4xx drops it with a snackbar. Single-flight per db: a call made during a run waits for it and then runs again.
 */
export async function flushVoice(db: BuylistDB, send: VoiceSend): Promise<void> {
  if (stopped.has(db)) return
  for (let active = running.get(db); active; active = running.get(db)) {
    await active.catch(() => {})
  }
  const p = run(db, send)
  running.set(db, p)
  try {
    await p
  } finally {
    if (running.get(db) === p) running.delete(db)
  }
}

/**
 * Permanently stops sending for this database (sign-out) and waits for a send that is in flight. Later flushVoice
 * calls do nothing, so a queued job can never go out with the next user's token.
 */
export async function stopVoice(db: BuylistDB): Promise<void> {
  stopped.add(db)
  for (let active = running.get(db); active; active = running.get(db)) {
    await active.catch(() => {})
  }
}

/** Send the recording time so relative dates survive offline delivery. */
export function n8nSend(url: string, getToken: () => string): VoiceSend {
  return async (job) => {
    const token = getToken()
    if (!token) return { status: 401 } // signed out: keep the job, ask for login
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ opId: job.opId, groupId: job.group, createdAt: job.createdAt, ...job.payload }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    return { status: res.status }
  }
}
