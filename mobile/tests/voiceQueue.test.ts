import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { openDb, type BuylistDB } from '../app/lib/db'
import { enqueueVoice, flushVoice, n8nSend, stopVoice, type VoiceJob } from '../app/lib/voiceQueue'
import { useUi } from '../app/stores/ui'

let db: BuylistDB
beforeEach(() => {
  setActivePinia(createPinia())
  db = openDb(`t-${Math.random()}`)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await db.delete()
})

const jobs = () => db.voiceJobs.toArray()
const status = (s: number) => async () => ({ status: s })

describe('voice queue', () => {
  test('enqueue stores a sending job with its own opId', async () => {
    const a = await enqueueVoice(db, 'g1', { text: 'молоко' })
    const b = await enqueueVoice(db, 'g1', { audio: 'QQ==', format: 'aac' })
    expect(a).toMatchObject({ group: 'g1', payload: { text: 'молоко' }, state: 'sending' })
    expect(a.opId).toMatch(/^[a-z0-9]{15}$/)
    expect(b.opId).not.toBe(a.opId)
    expect((await jobs()).map((j) => j.opId).sort()).toEqual([a.opId, b.opId].sort())
  })

  test('200: the job is gone', async () => {
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    await flushVoice(db, status(200))
    expect(await jobs()).toEqual([])
  })

  test('network error: the job stays as waiting; the next flush with 200 removes it', async () => {
    const job = await enqueueVoice(db, 'g1', { text: 'молоко' })
    await flushVoice(db, async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await jobs()).toMatchObject([{ opId: job.opId, state: 'waiting' }])
    const seen: VoiceJob[] = []
    await flushVoice(db, async (j) => {
      seen.push(j)
      return { status: 200 }
    })
    expect(seen.map((j) => j.opId)).toEqual([job.opId]) // retried under the same opId (server is idempotent)
    expect(await jobs()).toEqual([])
  })

  test('a job is shown as sending while it is on the wire', async () => {
    const job = await enqueueVoice(db, 'g1', { text: 'молоко' })
    await db.voiceJobs.update(job.opId, { state: 'waiting' })
    let during: string | undefined
    await flushVoice(db, async (j) => {
      during = (await db.voiceJobs.get(j.opId))?.state
      return { status: 200 }
    })
    expect(during).toBe('sending')
  })

  test.each([500, 502, 503, 408, 429])('%i is treated like a network error: waiting, retried later', async (code) => {
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    await flushVoice(db, status(code))
    expect(await jobs()).toMatchObject([{ state: 'waiting' }])
    expect(useUi().snackbar).toBeNull()
  })

  test('422 parse_failed: the job is removed and the snackbar asks to repeat', async () => {
    await enqueueVoice(db, 'g1', { text: 'бла' })
    await flushVoice(db, status(422))
    expect(await jobs()).toEqual([])
    expect(useUi().snackbar?.text).toBe('Не понял, повтори, пожалуйста')
  })

  test('other 4xx (400) are removed the same way', async () => {
    await enqueueVoice(db, 'g1', { text: 'бла' })
    await flushVoice(db, status(400))
    expect(await jobs()).toEqual([])
    expect(useUi().snackbar?.text).toBe('Не понял, повтори, пожалуйста')
  })

  test('401: the job stays (not "sending" forever), needLogin is set, no snackbar', async () => {
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    await flushVoice(db, status(401))
    expect(await jobs()).toMatchObject([{ state: 'waiting' }])
    expect(useUi().needLogin).toBe(true)
    expect(useUi().snackbar).toBeNull()
  })

  test('an offline job stops the run: later jobs are not sent, and all show as waiting', async () => {
    const a = await enqueueVoice(db, 'g1', { text: 'один' })
    const b = await enqueueVoice(db, 'g1', { text: 'два' })
    const send = vi.fn(async (): Promise<{ status: number }> => {
      throw new TypeError('Failed to fetch')
    })
    await flushVoice(db, send)
    expect(send).toHaveBeenCalledTimes(1)
    const rows = await jobs()
    expect(rows.map((j) => j.state)).toEqual(['waiting', 'waiting'])
    expect(rows.map((j) => j.opId).sort()).toEqual([a.opId, b.opId].sort())
  })

  test('a rejected job does not block the ones after it; jobs go out oldest first', async () => {
    const a = await enqueueVoice(db, 'g1', { text: 'бла' })
    await new Promise((r) => setTimeout(r, 2))
    const b = await enqueueVoice(db, 'g1', { text: 'молоко' })
    const order: string[] = []
    await flushVoice(db, async (j) => {
      order.push(j.opId)
      return { status: j.opId === a.opId ? 422 : 200 }
    })
    expect(order).toEqual([a.opId, b.opId])
    expect(await jobs()).toEqual([])
  })

  test('flushes never overlap: a second call waits for the running one', async () => {
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    let inFlight = 0
    let maxInFlight = 0
    const send = async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 10))
      inFlight--
      return { status: 200 }
    }
    await Promise.all([flushVoice(db, send), flushVoice(db, send)])
    expect(maxInFlight).toBe(1)
    expect(await jobs()).toEqual([])
  })

  test('jobs left in "sending" by a killed app are sent again on the next flush', async () => {
    const job = await enqueueVoice(db, 'g1', { text: 'молоко' }) // never flushed: the app died
    const db2 = openDb(db.name)
    await flushVoice(db2, status(200))
    expect(await db2.voiceJobs.get(job.opId)).toBeUndefined()
    db2.close()
  })
})

describe('n8nSend', () => {
  test('posts the original recording time, payload, and token with a timeout signal', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const send = n8nSend('https://n8n.test/webhook/buylist-app', () => 'tok')
    const res = await send({ opId: 'op1', group: 'g1', payload: { audio: 'QQ==', format: 'aac' }, state: 'sending', createdAt: 1 })
    expect(res).toEqual({ status: 200 })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://n8n.test/webhook/buylist-app')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ Authorization: 'tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ opId: 'op1', groupId: 'g1', audio: 'QQ==', format: 'aac', createdAt: 1 })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  test('no token: answers 401 without a request, so the job is kept and login is requested', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const send = n8nSend('https://n8n.test/x', () => '')
    expect(await send({ opId: 'o', group: 'g', payload: { text: 'a' }, state: 'sending', createdAt: 1 })).toEqual({ status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('an aborted request (timeout) rejects, which flushVoice reads as a network error', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    await flushVoice(db, n8nSend('https://n8n.test/x', () => 'tok'))
    expect(await jobs()).toMatchObject([{ state: 'waiting' }])
  })

  test('stopVoice waits for the send in flight, then later flushes send nothing', async () => {
    await enqueueVoice(db, 'g1', { text: 'молоко' })
    await enqueueVoice(db, 'g1', { text: 'хлеб' })
    let answer!: (r: { status: number }) => void
    const send = vi.fn(() => new Promise<{ status: number }>((r) => (answer = r)))
    const running = flushVoice(db, send)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    let stopped = false
    const stop = stopVoice(db).then(() => (stopped = true))
    await new Promise((r) => setTimeout(r, 20))
    expect(stopped).toBe(false)
    answer({ status: 200 })
    await running
    await stop

    await flushVoice(db, send)
    expect(send).toHaveBeenCalledTimes(1) // the second job was never sent
  })
})
