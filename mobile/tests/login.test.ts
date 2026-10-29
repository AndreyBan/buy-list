import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import PocketBase from 'pocketbase'

const calls: string[] = []
const api = vi.hoisted(() => ({
  startLogin: vi.fn(),
  requestCode: vi.fn(),
  confirmCode: vi.fn(),
  acceptInvite: vi.fn(),
  claimEmailInvites: vi.fn(),
}))
const session = vi.hoisted(() => ({ startSession: vi.fn() }))
const replace = vi.hoisted(() => vi.fn())

vi.mock('../app/lib/api', () => api)
vi.mock('../app/lib/session', () => session)
vi.mock('vue-router', () => ({ useRouter: () => ({ replace }) }))

import Login from '../app/pages/login.vue'
import { useUi } from '../app/stores/ui'
import { getPendingInvite, setPendingInvite } from '../app/lib/prefs'
import { syncLoop } from '../app/lib/transport'
import { openDb } from '../app/lib/db'
import { addItem, setDone } from '../app/lib/ops'

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  calls.length = 0
  localStorage.clear()
  api.startLogin.mockReset().mockResolvedValue('ok')
  api.requestCode.mockReset().mockResolvedValue('otp1')
  api.confirmCode.mockReset().mockImplementation(async () => void calls.push('confirmCode'))
  api.acceptInvite.mockReset().mockImplementation(async () => void calls.push('acceptInvite'))
  api.claimEmailInvites.mockReset().mockImplementation(async () => void calls.push('claimEmailInvites'))
  session.startSession.mockReset().mockImplementation(async () => void calls.push('startSession'))
  replace.mockReset()
})

async function enterEmail(w: ReturnType<typeof mount>, email = 'a@b.co') {
  await w.find('input[type=email]').setValue(email)
  await w.find('form').trigger('submit')
  await flushPromises()
}

async function enterCode(w: ReturnType<typeof mount>, code = '123456') {
  await w.find('input[inputmode=numeric]').setValue(code)
  await w.find('form').trigger('submit')
  await flushPromises()
}

test('invite_required shows the invitation-only text and no code field', async () => {
  api.startLogin.mockResolvedValue('invite_required')
  const w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  expect(w.text()).toContain('Вход только по приглашению. Попроси ссылку у того, кто уже пользуется приложением.')
  expect(w.find('input[inputmode=numeric]').exists()).toBe(false)
  expect(api.requestCode).not.toHaveBeenCalled()
})

test('a code is requested after startLogin ok; the pending invite token goes to startLogin', async () => {
  setPendingInvite('tok123')
  const w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w, ' A@B.co ')
  expect(api.startLogin).toHaveBeenCalledWith('a@b.co', 'tok123')
  expect(api.requestCode).toHaveBeenCalledWith('a@b.co')
  expect(w.find('input[inputmode=numeric]').exists()).toBe(true)
})

test('signing in with a pending invite: acceptInvite, then claimEmailInvites, then the sync starts', async () => {
  setPendingInvite('tok123')
  const ui = useUi()
  ui.needLogin = true
  const w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  await enterCode(w)
  expect(api.confirmCode).toHaveBeenCalledWith('otp1', '123456')
  expect(api.acceptInvite).toHaveBeenCalledWith('tok123')
  expect(calls).toEqual(['confirmCode', 'acceptInvite', 'claimEmailInvites', 'startSession'])
  expect(getPendingInvite()).toBeNull()
  expect(ui.needLogin).toBe(false)
  expect(replace).toHaveBeenCalledWith('/')
})

test('signing in without a pending invite skips acceptInvite but still claims email invites', async () => {
  const w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  await enterCode(w)
  expect(calls).toEqual(['confirmCode', 'claimEmailInvites', 'startSession'])
})

test('a wrong code shows an error and does not start the session', async () => {
  api.confirmCode.mockRejectedValue(new Error('bad'))
  const w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  await enterCode(w)
  expect(w.text()).toContain('Неверный код')
  expect(session.startSession).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})

test('an expired invite link is dropped, a network failure keeps it for next time', async () => {
  setPendingInvite('old')
  api.acceptInvite.mockRejectedValue(Object.assign(new Error('gone'), { status: 410 }))
  let w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  await enterCode(w)
  expect(getPendingInvite()).toBeNull()
  expect(session.startSession).toHaveBeenCalled()

  setPendingInvite('flaky')
  api.acceptInvite.mockRejectedValue(Object.assign(new Error('offline'), { status: 0 }))
  w = mount(Login, { global: { plugins: [pinia] } })
  await enterEmail(w)
  await enterCode(w)
  expect(getPendingInvite()).toBe('flaky')
})

// --- Review Focus 4: 401 while sending ----------------------------------------------------------

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Review Focus 4: 401 while sending', () => {
  let route: (method: string, path: string) => Response
  beforeEach(() => {
    vi.stubGlobal('fetch', async (url: string, init: any = {}) => route(init.method ?? 'GET', new URL(url).pathname))
  })
  afterEach(() => vi.unstubAllGlobals())

  const unauthorized = { data: {}, message: 'The request requires valid record authorization token.', status: 401 }
  const quiet = { realtime: false, deviceEvents: () => () => {} }

  function setup() {
    const pb = new PocketBase('http://pb.test')
    pb.autoCancellation(false)
    pb.authStore.save('tok', { id: 'u1', collectionName: 'users' } as any)
    const db = openDb('t-' + crypto.randomUUID())
    const ui = useUi()
    const loop = syncLoop(pb, db, { ...quiet, onAuth: () => (ui.needLogin = true) })
    return { db, ui, loop }
  }

  async function seed(db: ReturnType<typeof openDb>) {
    await db.groups.put({ id: 'g1', name: 'Семья' })
    const a = await addItem(db, 'u1', 'g1', 'shopping', 'Молоко')
    await setDone(db, 'u1', a.id, true)
    await addItem(db, 'u1', 'g1', 'todo', 'Позвонить')
    return a
  }

  test('401 on send: needLogin is set, the queue and local data stay untouched, signing in resumes sending', async () => {
    const { db, ui, loop } = setup()
    const a = await seed(db)
    const before = await db.outbox.orderBy('seq').toArray()
    route = () => json(401, unauthorized)

    await loop.start()
    expect(ui.needLogin).toBe(true)
    expect(await db.outbox.orderBy('seq').toArray()).toEqual(before)
    expect(await db.groups.count()).toBe(1)
    expect(await db.items.get(a.id)).toBeTruthy()

    // the user signs in again: the same queue goes out
    const sent: string[] = []
    route = (method, path) => {
      if (method !== 'GET' && path.includes('/items/')) sent.push(`${method} ${path.split('/').pop()}`)
      if (method === 'POST' && path.endsWith('/items/records')) sent.push('POST create')
      if (path.endsWith('/auth-refresh')) return json(200, { token: 'new', record: { id: 'u1' } })
      return json(200, { items: [], page: 1, perPage: 500, totalItems: 0, totalPages: 0 })
    }
    ui.needLogin = false
    await loop.start()
    expect(ui.needLogin).toBe(false)
    expect(await db.outbox.count()).toBe(0)
    expect(sent.filter((s) => s === 'POST create')).toHaveLength(2)
    loop.stop()
  })

  test('expired token (collection API answers 404/400 as a guest): needLogin, nothing dropped, group kept', async () => {
    const { db, ui, loop } = setup()
    await seed(db)
    const before = await db.outbox.count()
    route = (_m, path) => {
      if (path.endsWith('/auth-refresh')) return json(401, unauthorized)
      if (path.includes('/groups/records')) return json(404, { data: {}, message: 'nf', status: 404 })
      return json(400, { data: {}, message: 'Failed to create record.', status: 400 })
    }
    await loop.start()
    expect(ui.needLogin).toBe(true)
    expect(await db.outbox.count()).toBe(before)
    expect(await db.groups.count()).toBe(1)
    expect(await db.items.count()).toBe(2)
    loop.stop()
  })
})
