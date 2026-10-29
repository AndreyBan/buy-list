import { afterAll, beforeAll, expect, test } from 'vitest'
import { startPb, type Pb } from './setup'
import { createUser, type TestUser } from './helpers'

let pb: Pb
beforeAll(async () => {
  pb = await startPb()
})
afterAll(async () => {
  await pb?.stop()
})

/** Adds a member directly (superuser) with an explicit, strictly increasing join time. */
let tick = 0
async function addMember(groupId: string, userId: string) {
  const joined = new Date(Date.UTC(2030, 0, 1, 0, 0, ++tick)).toISOString().replace('T', ' ')
  await pb.superuser.collection('memberships').create({ group: groupId, user: userId, joined_at: joined })
}

async function newGroup(owner: TestUser, name = 'Семья') {
  return owner.client.collection('groups').create({ name })
}

function post(u: TestUser, path: string) {
  return fetch(`${pb.url}/api/buylist/groups/${path}`, { method: 'POST', headers: { Authorization: u.client.authStore.token } })
}

function get(u: TestUser, path: string) {
  return fetch(`${pb.url}/api/buylist/groups/${path}`, { headers: { Authorization: u.client.authStore.token } })
}

test('creator becomes owner and member; is_personal in body is ignored', async () => {
  const a = await createUser('a@g.local')
  const b = await createUser('b@g.local')
  const g = await a.client.collection('groups').create({ name: 'Семья', is_personal: true, owner: b.id })
  expect(g).toMatchObject({ owner: a.id, is_personal: false })
  const members = await a.client.collection('memberships').getFullList({ filter: `group = "${g.id}"` })
  expect(members.map((m) => m.user)).toEqual([a.id])
  expect(await b.client.collection('groups').getFullList({ filter: `id = "${g.id}"` })).toHaveLength(0)
})

test('owner leaves -> oldest remaining member becomes owner', async () => {
  const a = await createUser('a1@g.local')
  const b = await createUser('b1@g.local')
  const c = await createUser('c1@g.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)
  await addMember(g.id, c.id)

  const r = await post(a, `${g.id}/leave`)
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true, deleted: false })

  const after = await pb.superuser.collection('groups').getOne(g.id)
  expect(after.owner).toBe(b.id)
  const members = await pb.superuser.collection('memberships').getFullList({ filter: `group = "${g.id}"` })
  expect(members.map((m) => m.user).sort()).toEqual([b.id, c.id].sort())
})

test('non-owner leaves -> owner unchanged', async () => {
  const a = await createUser('a2@g.local')
  const b = await createUser('b2@g.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)
  const r = await post(b, `${g.id}/leave`)
  expect(await r.json()).toEqual({ ok: true, deleted: false })
  expect((await pb.superuser.collection('groups').getOne(g.id)).owner).toBe(a.id)
})

test('last member leaves -> group deleted, items gone', async () => {
  const a = await createUser('a3@g.local')
  const g = await newGroup(a)
  await a.client.collection('items').create({ id: 'aaaaaaaaaaaaaa3', group: g.id, list: 'shopping', text: 'Молоко', source: 'text' })
  const r = await post(a, `${g.id}/leave`)
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true, deleted: true })
  expect(await pb.superuser.collection('groups').getFullList({ filter: `id = "${g.id}"` })).toHaveLength(0)
  expect(await pb.superuser.collection('items').getFullList({ filter: `group = "${g.id}"` })).toHaveLength(0)
})

test('leave by a non-member -> 403', async () => {
  const a = await createUser('a4@g.local')
  const x = await createUser('x4@g.local')
  const g = await newGroup(a)
  expect((await post(x, `${g.id}/leave`)).status).toBe(403)
})

test('personal group: leave -> 403, delete -> 4xx', async () => {
  const a = await createUser('a5@g.local')
  const [personal] = await a.client.collection('groups').getFullList()
  expect(personal.is_personal).toBe(true)
  const r = await post(a, `${personal.id}/leave`)
  expect(r.status).toBe(403)
  expect((await r.json()).data.code.code).toBe('forbidden')
  await expect(a.client.collection('groups').delete(personal.id)).rejects.toMatchObject({ status: 404 })
  expect(await a.client.collection('groups').getFullList()).toHaveLength(1)
})

test('only owner can remove member; removed member no longer sees items', async () => {
  const a = await createUser('a6@g.local')
  const b = await createUser('b6@g.local')
  const c = await createUser('c6@g.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)
  await addMember(g.id, c.id)
  await a.client.collection('items').create({ id: 'aaaaaaaaaaaaaa6', group: g.id, list: 'todo', text: 'Позвонить', source: 'text' })
  expect(await b.client.collection('items').getFullList()).toHaveLength(1)

  expect((await post(b, `${g.id}/members/${c.id}/remove`)).status).toBe(403)
  expect(await pb.superuser.collection('memberships').getFullList({ filter: `group = "${g.id}"` })).toHaveLength(3)

  const r = await post(a, `${g.id}/members/${b.id}/remove`)
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true })
  expect(await b.client.collection('items').getFullList()).toHaveLength(0)
  expect(await b.client.collection('groups').getFullList({ filter: `id = "${g.id}"` })).toHaveLength(0)

  // owner cannot remove self (must leave), non-member target -> 404
  expect((await post(a, `${g.id}/members/${a.id}/remove`)).status).toBe(400)
  expect((await post(a, `${g.id}/members/${b.id}/remove`)).status).toBe(404)
})

test('members endpoint returns isOwner flag; foreign user -> 403', async () => {
  const a = await createUser('a7@g.local', 'Аня')
  const b = await createUser('b7@g.local', 'Боря')
  const x = await createUser('x7@g.local')
  const g = await newGroup(a)
  await addMember(g.id, b.id)

  const r = await get(b, `${g.id}/members`)
  expect(r.status).toBe(200)
  const { members } = await r.json()
  expect(members).toHaveLength(2)
  const byId = Object.fromEntries(members.map((m: any) => [m.id, m]))
  expect(byId[a.id]).toMatchObject({ name: 'Аня', email: 'a7@g.local', isOwner: true })
  expect(byId[b.id]).toMatchObject({ name: 'Боря', email: 'b7@g.local', isOwner: false })
  expect(Object.keys(byId[a.id]).sort()).toEqual(['color', 'email', 'id', 'isOwner', 'name'])

  expect((await get(x, `${g.id}/members`)).status).toBe(403)
  expect((await fetch(`${pb.url}/api/buylist/groups/${g.id}/members`)).status).toBe(401)
})
