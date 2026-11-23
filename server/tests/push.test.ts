import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { startPb, SECRET, type Pb } from './setup'
import { createUser, type TestUser } from './helpers'
import { startStubN8n, type StubN8n } from './stub-n8n'

const WINDOW = 300_000
const fixture = `routerAdd('POST', '/api/test/push', (e) => {
  const { dispatch } = require(__hooks + '/lib/push.js')
  dispatch(e.app, Number(e.requestInfo().body.now))
  return e.noContent(204)
}, $apis.requireSuperuserAuth())`

let pb: Pb
let n8n: StubN8n
let response: [number, unknown]

beforeEach(async () => {
  response = [200, { result: 'sent' }]
  n8n = await startStubN8n(() => response)
  pb = await startPb({ n8nUrl: n8n.url, push: true, extraHooks: fixture })
})
afterEach(async () => {
  await pb?.stop()
  await n8n?.stop()
})

const payloads = () => n8n.requests.filter((r) => r.path === '/webhook/buylist-push').map((r) => r.body as any)

function setDevice(user: TestUser, device: { installationId: string; bindingId: string; token: string; revision: number }, method = 'PUT') {
  return user.client.send('/api/buylist/push/device', { method, body: device })
}

async function install(user: TestUser, token: string) {
  const device = { installationId: randomUUID(), bindingId: randomUUID(), token: `${token}-${'x'.repeat(32)}`, revision: 1 }
  await setDevice(user, device)
  return device
}

function rotate(device: { installationId: string; bindingId: string; token: string; revision: number }) {
  return fetch(`${pb.url}/api/buylist/push/device/rotate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(device),
  })
}

async function groupWith(a: TestUser, b: TestUser) {
  const group = await a.client.collection('groups').create({ name: 'Семья' })
  const membership = await pb.superuser.collection('memberships').create({ group: group.id, user: b.id })
  return { group, membership }
}

async function add(user: TestUser, group: string, text: string, list = 'todo') {
  return user.client.collection('items').create({ group, list, text, category: 'Другое' })
}

async function run(now: number) {
  await pb.superuser.send('/api/test/push', { method: 'POST', body: { now } })
}

async function putInNextWindow(...items: string[]) {
  const start = (Math.floor(Date.now() / WINDOW) + 1) * WINDOW
  const events = pb.superuser.collection('item_events')
  for (const item of items) {
    const row = await events.getFirstListItem(`item = "${item}" && action = "created"`)
    await events.update(row.id, { at: new Date(start + 1_000).toISOString() })
  }
  return start + WINDOW
}

test('only newly created items reach the other members, with one push per list and closed window', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const stranger = await createUser('stranger@test.local')
  const { group } = await groupWith(a, b)
  await add(a, group.id, 'До регистрации')
  const author = await install(a, 'author')
  const member = await install(b, 'member')
  const memberSecondDevice = await install(b, 'member-second')
  await install(stranger, 'stranger')

  const todo = await add(a, group.id, 'Позвонить')
  const next = await add(a, group.id, 'Полить')
  const deleted = await add(a, group.id, 'Удалённый', 'shopping')
  await a.client.collection('items').update(deleted.id, { deleted: true })
  await a.client.collection('items').update(todo.id, { done: true, text: 'Обновление' })
  const body = { opId: 'push-voice', groupId: group.id, items: [{ list: 'shopping', text: 'Хлеб', category: 'Другое' }] }
  const voice = await b.client.send('/api/buylist/ingest', { method: 'POST', body })
  await b.client.send('/api/buylist/ingest', { method: 'POST', body })
  await pb.superuser.collection('alice_links').create({ user: b.id, yandex_user_id: 'alice-member', target_group: group.id })
  const alice = await fetch(`${pb.url}/api/buylist/alice/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Buylist-Secret': SECRET },
    body: JSON.stringify({ opId: 'push-alice', yandexUserId: 'alice-member', items: [{ list: 'shopping', text: 'Молоко', category: 'Другое' }] }),
  })
  expect(alice.status).toBe(200)
  const aliceItem = (await alice.json()).items[0]
  const end = await putInNextWindow(todo.id, next.id, deleted.id, voice.items[0].id, aliceItem.id)
  await run(end - 1)
  expect(payloads()).toEqual([])
  await run(end)
  await run(end + 60_000)

  expect(payloads()).toHaveLength(3)
  expect(payloads()).toEqual(expect.arrayContaining([
    expect.objectContaining({ token: member.token, data: expect.objectContaining({ groupId: group.id, list: 'todo', recipientId: b.id, bindingId: member.bindingId, title: 'Семья · Дела', body: 'Добавлены новые пункты' }) }),
    expect.objectContaining({ token: memberSecondDevice.token, data: expect.objectContaining({ groupId: group.id, list: 'todo', recipientId: b.id, bindingId: memberSecondDevice.bindingId }) }),
    expect.objectContaining({ token: author.token, data: expect.objectContaining({ groupId: group.id, list: 'shopping', recipientId: a.id, bindingId: author.bindingId, title: 'Семья · Покупки' }) }),
  ]))
  expect(n8n.requests.every((r) => r.headers['x-buylist-secret'] === SECRET)).toBe(true)
})

test('a failed delivery is retried with the updated token and the same delivery id', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const { group } = await groupWith(a, b)
  const device = await install(b, 'old-token')
  const item = await add(a, group.id, 'Купить')
  const end = await putInNextWindow(item.id)
  response = [503, {}]
  await run(end)
  const updated = { ...device, token: `${'new-token-'.repeat(5)}`, revision: 2 }
  expect((await rotate({ ...updated, bindingId: randomUUID() })).status).toBe(404)
  expect((await rotate(updated)).status).toBe(204)
  await setDevice(b, device) // a late request must not restore the obsolete token
  response = [200, { result: 'sent' }]
  await run(end + 60_000)
  expect(payloads().map((p) => p.token)).toEqual([device.token, updated.token])
  expect(payloads()[0].data.deliveryId).toBe(payloads()[1].data.deliveryId)
})

test('membership is checked again before a retry and other users cannot revoke an installation', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const { group, membership } = await groupWith(a, b)
  const device = await install(b, 'member')
  await setDevice(a, { ...device, revision: 2 }, 'DELETE')
  const item = await add(a, group.id, 'Купить')
  const end = await putInNextWindow(item.id)
  response = [503, {}]
  await run(end)
  expect(payloads()).toHaveLength(1)
  await pb.superuser.collection('memberships').delete(membership.id)
  await run(end + 60_000)
  expect(payloads()).toHaveLength(1)
})

test('an expired FCM token is removed and another account cannot register it before removal', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const { group } = await groupWith(a, b)
  const device = await install(b, 'member')
  await expect(setDevice(a, { ...device, installationId: randomUUID(), bindingId: randomUUID() })).rejects.toMatchObject({ status: 409 })
  await expect(b.client.collection('push_devices').getFullList()).rejects.toMatchObject({ status: 403 })
  const item = await add(a, group.id, 'Купить')
  const end = await putInNextWindow(item.id)
  response = [200, { result: 'unregistered' }]
  await run(end)
  const saved = await pb.superuser.collection('push_devices').getFirstListItem(`installation_id = "${device.installationId}"`)
  expect(saved).toMatchObject({ enabled: true, token: '' })
  expect((await rotate({ ...device, token: `${'new-token-'.repeat(5)}`, revision: 2 })).status).toBe(204)
  await run(end + 60_000)
  expect(payloads()).toHaveLength(1)
})

test('late registration and background rotation cannot overwrite a new account or undo an opt-out', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const old = await install(a, 'old')
  const current = { ...old, bindingId: randomUUID(), revision: 3 }
  await setDevice(b, current)
  await setDevice(a, old)
  expect((await rotate({ ...old, revision: 4 })).status).toBe(404)
  const devices = pb.superuser.collection('push_devices')
  const saved = () => devices.getFirstListItem(`installation_id = "${current.installationId}"`)
  expect(await saved()).toMatchObject({ user: b.id, binding_id: current.bindingId })
  await setDevice(b, { ...current, revision: 4 }, 'DELETE')
  await setDevice(b, current)
  expect((await rotate({ ...current, revision: 5 })).status).toBe(404)
  expect(await saved()).toMatchObject({ enabled: false, token: '' })
})

test('revocation before the initial registration of a new account prevents its late PUT', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('member@test.local')
  const old = await install(a, 'old')
  const next = { ...old, bindingId: randomUUID(), revision: 3 }
  await setDevice(b, { ...next, revision: 4 }, 'DELETE')
  await setDevice(b, next)
  const saved = await pb.superuser.collection('push_devices').getFirstListItem(`installation_id = "${old.installationId}"`)
  expect(saved).toMatchObject({ user: a.id, binding_id: old.bindingId, token: old.token })
})
