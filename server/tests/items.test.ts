import { afterAll, beforeAll, expect, test } from 'vitest'
import { startPb, SECRET, type Pb } from './setup'
import { createUser, type TestUser } from './helpers'
import { startStubN8n, type StubN8n } from './stub-n8n'

let pb: Pb
let n8n: StubN8n
beforeAll(async () => {
  n8n = await startStubN8n()
  pb = await startPb({ n8nUrl: n8n.url })
})
afterAll(async () => {
  await pb?.stop()
  await n8n?.stop()
})

async function newGroup(owner: TestUser, name = 'Семья') {
  return owner.client.collection('groups').create({ name })
}

async function addMember(groupId: string, userId: string) {
  await pb.superuser.collection('memberships').create({ group: groupId, user: userId })
}

async function addItem(u: TestUser, groupId: string, data: Record<string, unknown> = {}) {
  return u.client.collection('items').create({ group: groupId, list: 'todo', text: 'Позвонить', ...data })
}

async function events(itemId: string) {
  return pb.superuser.collection('item_events').getFullList({ filter: `item = "${itemId}"`, sort: 'at,@rowid' })
}

function ingest(u: TestUser | null, body: unknown) {
  return fetch(`${pb.url}/api/buylist/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(u ? { Authorization: u.client.authStore.token } : {}) },
    body: JSON.stringify(body),
  })
}

function setCategory(itemId: string, category: string, secret: string | null = SECRET) {
  return fetch(`${pb.url}/api/buylist/items/${itemId}/category`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Buylist-Secret': secret } : {}) },
    body: JSON.stringify({ category }),
  })
}

async function liveItems(groupId: string, list: string) {
  return pb.superuser.collection('items').getFullList({ filter: `group = "${groupId}" && list = "${list}" && deleted = false`, sort: 'created,@rowid' })
}

test('toggling done writes done/undone events with user and time', async () => {
  const a = await createUser('a@i.local')
  const b = await createUser('b@i.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)

  const item = await addItem(a, g.id)
  expect(item.created_by).toBe(a.id)

  const before = Date.now()
  const done = await b.client.collection('items').update(item.id, { done: true })
  expect(done.done_by).toBe(b.id)
  expect(done.done_at).not.toBe('')
  await a.client.collection('items').update(item.id, { done: false })

  const ev = await events(item.id)
  expect(ev.map((x) => x.action)).toEqual(['created', 'done', 'undone'])
  expect(ev.map((x) => x.user)).toEqual([a.id, b.id, a.id])
  for (const x of ev) {
    expect(x).toMatchObject({ group: g.id, list: 'todo', text: 'Позвонить' })
    expect(Date.parse(x.at.replace(' ', 'T'))).toBeGreaterThan(before - 5_000)
  }
  // a user reads their own events through the API
  const mine = await b.client.collection('item_events').getFullList({ filter: `item = "${item.id}"` })
  expect(mine.map((x) => x.action)).toEqual(['done'])
})

test('client cannot forge done_by or created_by', async () => {
  const a = await createUser('a2@i.local')
  const b = await createUser('b2@i.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)

  const item = await addItem(a, g.id, { created_by: b.id })
  expect(item.created_by).toBe(a.id)
  expect((await events(item.id))[0].user).toBe(a.id)

  const done = await a.client.collection('items').update(item.id, { done: true, done_by: b.id })
  expect(done.done_by).toBe(a.id)
})

test('moving an item to another group is rejected', async () => {
  const a = await createUser('a3@i.local')
  const b = await createUser('b3@i.local')
  const mine = await newGroup(a, 'Моя')
  const other = await newGroup(a, 'Другая')
  const foreign = await newGroup(b, 'Чужая')
  const item = await addItem(a, mine.id)

  await expect(a.client.collection('items').update(item.id, { group: other.id })).rejects.toMatchObject({ status: 404 })
  await expect(a.client.collection('items').update(item.id, { group: foreign.id })).rejects.toMatchObject({ status: 404 })
  expect((await pb.superuser.collection('items').getOne(item.id)).group).toBe(mine.id)
  // other fields still editable
  expect((await a.client.collection('items').update(item.id, { text: 'Новое' })).text).toBe('Новое')
})

test('soft delete writes deleted event; event survives', async () => {
  const a = await createUser('a4@i.local')
  const g = await newGroup(a)
  const item = await addItem(a, g.id)
  await a.client.collection('items').update(item.id, { deleted: true })

  const ev = await events(item.id)
  expect(ev.map((x) => x.action)).toEqual(['created', 'deleted'])
  expect(ev[1]).toMatchObject({ user: a.id, text: 'Позвонить', group: g.id })

  // clients cannot hard-delete items, so the history stays; the row is only flagged
  await expect(a.client.collection('items').delete(item.id)).rejects.toMatchObject({ status: 403 })
  expect((await events(item.id)).length).toBe(2)
  expect((await pb.superuser.collection('items').getOne(item.id)).deleted).toBe(true)
})

test('shopping item without category triggers categorize webhook with secret; category route sets it', async () => {
  const a = await createUser('a5@i.local')
  const g = await newGroup(a)
  const before = n8n.requests.length

  const item = await addItem(a, g.id, { list: 'shopping', text: 'Молоко' })
  const reqs = await n8n.waitForRequests(before + 1)
  const r = reqs[before]
  expect(r.method).toBe('POST')
  expect(r.path).toBe('/webhook/buylist-categorize')
  expect(r.headers['x-buylist-secret']).toBe(SECRET)
  expect(r.body).toEqual({ itemId: item.id, text: 'Молоко' })

  const res = await setCategory(item.id, 'Молочное и яйца')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
  expect((await pb.superuser.collection('items').getOne(item.id)).category).toBe('Молочное и яйца')

  // with a category, or on the todo list, no webhook is called
  const n = n8n.requests.length
  await addItem(a, g.id, { list: 'shopping', text: 'Хлеб', category: 'Хлеб и выпечка' })
  await addItem(a, g.id, { list: 'todo', text: 'Позвонить' })
  await new Promise((r) => setTimeout(r, 500))
  expect(n8n.requests.length).toBe(n)
})

test('category route without secret → 401; unknown category → Другое', async () => {
  const a = await createUser('a6@i.local')
  const g = await newGroup(a)
  const item = await addItem(a, g.id, { list: 'shopping', text: 'Гвозди', category: 'Для дома' })

  expect((await setCategory(item.id, 'Напитки', null)).status).toBe(401)
  expect((await setCategory(item.id, 'Напитки', 'wrong')).status).toBe(401)
  expect((await pb.superuser.collection('items').getOne(item.id)).category).toBe('Для дома')

  expect((await setCategory(item.id, 'Что-то странное')).status).toBe(200)
  expect((await pb.superuser.collection('items').getOne(item.id)).category).toBe('Другое')

  expect((await setCategory('nonexistent000', 'Напитки')).status).toBe(404)
})

test('ingest dedups: existing undone item untouched, existing done item becomes undone, new item created', async () => {
  const a = await createUser('a7@i.local')
  const g = await newGroup(a)
  const milk = await addItem(a, g.id, { list: 'shopping', text: 'Молоко', category: 'Молочное и яйца' })
  const bread = await addItem(a, g.id, { list: 'shopping', text: 'Хлеб', category: 'Хлеб и выпечка' })
  await a.client.collection('items').update(bread.id, { done: true })
  const milkUpdated = (await pb.superuser.collection('items').getOne(milk.id)).updated

  const res = await ingest(a, {
    opId: 'op-dedup-1',
    groupId: g.id,
    source: 'voice',
    items: [
      { text: 'Молоко!', list: 'shopping' },
      { text: 'хлеб', list: 'shopping' },
      { text: 'Сыр', list: 'shopping', category: 'Молочное и яйца' },
      { text: 'Мандарины', list: 'shopping', category: 'Не из списка' },
      { text: 'Молоко', list: 'todo' }, // same text, other list: not a duplicate
    ],
  })
  expect(res.status).toBe(200)
  const out = (await res.json()).items as any[]
  expect(out.map((x) => x.text)).toEqual(['Молоко', 'Хлеб', 'Сыр', 'Мандарины', 'Молоко'])
  expect(out[0].id).toBe(milk.id)
  expect(out[1].id).toBe(bread.id)

  expect((await pb.superuser.collection('items').getOne(milk.id)).updated).toBe(milkUpdated)
  expect((await pb.superuser.collection('items').getOne(bread.id)).done).toBe(false)
  expect((await events(bread.id)).map((x) => x.action)).toEqual(['created', 'done', 'undone'])
  expect((await events(bread.id))[2].user).toBe(a.id)

  const cheese = out[2]
  expect(cheese).toMatchObject({ list: 'shopping', category: 'Молочное и яйца', source: 'voice', created_by: a.id, done: false, deleted: false })
  expect(out[3].category).toBe('Другое')
  expect(out[4]).toMatchObject({ list: 'todo', category: '' })
  expect(await liveItems(g.id, 'shopping')).toHaveLength(4)
  expect(await liveItems(g.id, 'todo')).toHaveLength(1)
  expect((await events(cheese.id)).map((x) => x.action)).toEqual(['created'])
})

test('ingest ignores deleted items and duplicates inside one batch', async () => {
  const a = await createUser('a8@i.local')
  const g = await newGroup(a)
  const old = await addItem(a, g.id, { list: 'shopping', text: 'Чай', category: 'Напитки' })
  await a.client.collection('items').update(old.id, { deleted: true })

  const res = await ingest(a, {
    opId: 'op-dedup-2',
    groupId: g.id,
    source: 'voice',
    items: [
      { text: 'Чай', list: 'shopping', category: 'Напитки' },
      { text: 'чай.', list: 'shopping' },
    ],
  })
  const out = (await res.json()).items as any[]
  expect(out[0].id).not.toBe(old.id)
  expect(out[1].id).toBe(out[0].id)
  expect(await liveItems(g.id, 'shopping')).toHaveLength(1)
})

test('ingest same opId twice creates nothing new and returns same ids', async () => {
  const a = await createUser('a9@i.local')
  const g = await newGroup(a)
  const body = {
    opId: 'op-twice',
    groupId: g.id,
    source: 'voice',
    items: [
      { text: 'Яйца', list: 'shopping', category: 'Молочное и яйца' },
      { text: 'Позвонить маме', list: 'todo' },
    ],
  }
  const first = (await (await ingest(a, body)).json()).items as any[]
  const secondRes = await ingest(a, body)
  expect(secondRes.status).toBe(200)
  const second = (await secondRes.json()).items as any[]
  expect(second.map((x) => x.id)).toEqual(first.map((x) => x.id))
  expect(first).toHaveLength(2)
  expect(await liveItems(g.id, 'shopping')).toHaveLength(1)
  expect(await liveItems(g.id, 'todo')).toHaveLength(1)
  expect(await pb.superuser.collection('ingest_ops').getFullList({ filter: 'op_id = "op-twice"' })).toHaveLength(1)
})

test('ingest with the same opId sent concurrently creates the items once', async () => {
  const a = await createUser('a14@i.local')
  const g = await newGroup(a)
  const body = { opId: 'op-race', groupId: g.id, source: 'voice', items: [{ text: 'Рис', list: 'shopping', category: 'Бакалея' }] }
  const rs = await Promise.all([1, 2, 3, 4].map(() => ingest(a, body)))
  expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200])
  const ids = await Promise.all(rs.map(async (r) => ((await r.json()).items as any[]).map((x) => x.id)))
  for (const x of ids) expect(x).toEqual(ids[0])
  expect(ids[0]).toHaveLength(1)
  expect(await liveItems(g.id, 'shopping')).toHaveLength(1)
})

test('ingest into foreign group → 403', async () => {
  const a = await createUser('a10@i.local')
  const b = await createUser('b10@i.local')
  const g = await newGroup(a)
  const res = await ingest(b, { opId: 'op-foreign', groupId: g.id, source: 'voice', items: [{ text: 'Хлеб', list: 'shopping' }] })
  expect(res.status).toBe(403)
  expect(await liveItems(g.id, 'shopping')).toHaveLength(0)
  expect(await pb.superuser.collection('ingest_ops').getFullList({ filter: 'op_id = "op-foreign"' })).toHaveLength(0)
  expect((await ingest(null, { opId: 'op-anon', groupId: g.id, source: 'voice', items: [] })).status).toBe(401)
})

test('ingest qty overwrite on duplicate', async () => {
  const a = await createUser('a11@i.local')
  const g = await newGroup(a)
  const milk = await addItem(a, g.id, { list: 'shopping', text: 'Молоко', qty: '1 л', category: 'Молочное и яйца' })

  const keep = (await (await ingest(a, { opId: 'op-qty-1', groupId: g.id, source: 'voice', items: [{ text: 'молоко', qty: '', list: 'shopping' }] })).json()).items
  expect(keep[0]).toMatchObject({ id: milk.id, qty: '1 л' })

  const over = (await (await ingest(a, { opId: 'op-qty-2', groupId: g.id, source: 'voice', items: [{ text: 'Молоко', qty: '2 л', list: 'shopping' }] })).json()).items
  expect(over[0]).toMatchObject({ id: milk.id, qty: '2 л' })
  expect((await pb.superuser.collection('items').getOne(milk.id)).qty).toBe('2 л')
})

test('ingest validates input', async () => {
  const a = await createUser('a12@i.local')
  const g = await newGroup(a)
  const bad = (body: unknown) => ingest(a, body).then((r) => r.status)
  expect(await bad({ groupId: g.id, source: 'voice', items: [] })).toBe(400) // no opId
  expect(await bad({ opId: 'x1', source: 'voice', items: [] })).toBe(400) // no groupId
  expect(await bad({ opId: 'x2', groupId: g.id, source: 'voice' })).toBe(400) // no items
  expect(await bad({ opId: 'x3', groupId: g.id, source: 'voice', items: [{ text: 'a', list: 'nope' }] })).toBe(400)
  expect(await bad({ opId: 'x4', groupId: g.id, source: 'voice', items: [{ text: '  ', list: 'todo' }] })).toBe(400)
})

test('categorize webhook failure never fails item creation', async () => {
  const a = await createUser('a13@i.local')
  const g = await newGroup(a)
  await n8n.stop() // connection refused from now on
  const item = await addItem(a, g.id, { list: 'shopping', text: 'Сахар' })
  expect(item.category).toBe('')
  expect((await events(item.id)).map((x) => x.action)).toEqual(['created'])
})
