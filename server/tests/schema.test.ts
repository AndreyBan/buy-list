import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import PocketBase from 'pocketbase'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startPb, SECRET, type Pb } from './setup'
import { createUser } from './helpers'

let pb: Pb
beforeAll(async () => {
  pb = await startPb()
})
afterAll(async () => {
  await pb?.stop()
})

test('new user gets a personal group with membership', async () => {
  const u = await createUser('a@x.local')
  const groups = await u.client.collection('groups').getFullList()
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ is_personal: true, owner: u.id, name: 'Личное' })
  const members = await u.client.collection('memberships').getFullList()
  expect(members).toHaveLength(1)
  expect(members[0]).toMatchObject({ group: groups[0].id, user: u.id })
})

test('items of a foreign group are invisible and not creatable', async () => {
  const a = await createUser('a2@x.local')
  const b = await createUser('b2@x.local')
  const [ga] = await a.client.collection('groups').getFullList()
  await a.client.collection('items').create({ id: 'aaaaaaaaaaaaaa1', group: ga.id, list: 'shopping', text: 'Молоко', source: 'text' })
  expect(await b.client.collection('items').getFullList()).toHaveLength(0)
  await expect(b.client.collection('items').create({ group: ga.id, list: 'todo', text: 'x', source: 'text' })).rejects.toMatchObject({ status: 400 })
})

test('client-generated id is kept', async () => {
  const u = await createUser('c@x.local')
  const [g] = await u.client.collection('groups').getFullList()
  await u.client.collection('items').create({ id: 'abcdefghij12345', group: g.id, list: 'todo', text: 'Позвонить', source: 'text' })
  const got = await u.client.collection('items').getOne('abcdefghij12345')
  expect(got).toMatchObject({ id: 'abcdefghij12345', text: 'Позвонить', done: false, deleted: false })
})

test('users cannot be created by clients', async () => {
  const anon = new PocketBase(pb.url)
  await expect(
    anon.collection('users').create({ email: 'evil@x.local', password: 'password123', passwordConfirm: 'password123' }),
  ).rejects.toMatchObject({ status: 403 })
  const u = await createUser('d@x.local')
  await expect(
    u.client.collection('users').create({ email: 'evil2@x.local', password: 'password123', passwordConfirm: 'password123' }),
  ).rejects.toMatchObject({ status: 403 })
})

test('normalizeKey matches shared cases', async () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const cases: [string, string][] = JSON.parse(readFileSync(resolve(here, '../../shared/normalize-cases.json'), 'utf8'))
  expect(cases.length).toBeGreaterThan(0)
  for (const [input, expected] of cases) {
    const r = await fetch(`${pb.url}/api/buylist/debug/normalize?s=${encodeURIComponent(input)}`, {
      headers: { 'X-Buylist-Secret': SECRET },
    })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ key: expected })
  }
  const noSecret = await fetch(`${pb.url}/api/buylist/debug/normalize?s=x`)
  expect(noSecret.status).toBe(401)
})
