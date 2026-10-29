import { afterAll, beforeAll, expect, test } from 'vitest'
import { startPb, SECRET, type Pb } from './setup'
import { createUser, type TestUser } from './helpers'

let pb: Pb
beforeAll(async () => {
  pb = await startPb()
})
afterAll(async () => {
  await pb?.stop()
})

function post(path: string, body: unknown, opts: { secret?: string | null; user?: TestUser } = {}) {
  const secret = opts.secret === undefined ? SECRET : opts.secret
  return fetch(`${pb.url}/api/buylist/alice/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { 'X-Buylist-Secret': secret } : {}),
      ...(opts.user ? { Authorization: opts.user.client.authStore.token } : {}),
    },
    body: JSON.stringify(body),
  })
}

async function issueCode(u: TestUser): Promise<{ code: string; expiresAt: string }> {
  const r = await post('code', {}, { secret: null, user: u })
  expect(r.status).toBe(200)
  return r.json()
}

async function link(u: TestUser) {
  return pb.superuser.collection('alice_links').getFirstListItem(`user = "${u.id}"`)
}

async function personalGroup(u: TestUser) {
  return pb.superuser.collection('groups').getFirstListItem(`owner = "${u.id}" && is_personal = true`)
}

async function pair(u: TestUser, ids: { yandexUserId?: string; applicationId?: string }) {
  const { code } = await issueCode(u)
  const r = await post('pair', { code, ...ids })
  expect(r.status).toBe(200)
}

test('code is 4 digits and expires in about 10 minutes', async () => {
  const u = await createUser('c1@a.local')
  const before = Date.now()
  const { code, expiresAt } = await issueCode(u)
  expect(code).toMatch(/^\d{4}$/)
  const left = new Date(expiresAt.replace(' ', 'T')).getTime() - before
  expect(left).toBeGreaterThan(9 * 60_000)
  expect(left).toBeLessThanOrEqual(10 * 60_000 + 5_000)
  const l = await link(u)
  expect(l.pairing_code).toBe(code)
})

test('code route requires user auth', async () => {
  const r = await post('code', {}, { secret: SECRET })
  expect(r.status).toBe(401)
})

test('default target group: personal when alone, first non-personal by creation otherwise', async () => {
  const u = await createUser('d1@a.local')
  await issueCode(u)
  const personal = await personalGroup(u)
  expect((await link(u)).target_group).toBe(personal.id)

  const g1 = await u.client.collection('groups').create({ name: 'Первая' })
  await u.client.collection('groups').create({ name: 'Вторая' })
  // re-issuing keeps the stored target while the user is still a member of it
  await issueCode(u)
  expect((await link(u)).target_group).toBe(personal.id)

  // a fresh user gets the earliest non-personal group
  const v = await createUser('d2@a.local')
  const h1 = await v.client.collection('groups').create({ name: 'Раньше' })
  await v.client.collection('groups').create({ name: 'Позже' })
  await issueCode(v)
  expect((await link(v)).target_group).toBe(h1.id)
  expect(g1.id).not.toBe(h1.id)
})

test('target group is reset to the default when the user left it', async () => {
  const u = await createUser('d3@a.local')
  const g = await u.client.collection('groups').create({ name: 'Скоро уйду' })
  await issueCode(u)
  expect((await link(u)).target_group).toBe(g.id)
  const m = await pb.superuser.collection('memberships').getFirstListItem(`group = "${g.id}" && user = "${u.id}"`)
  await pb.superuser.collection('memberships').delete(m.id)
  await issueCode(u)
  expect((await link(u)).target_group).toBe((await personalGroup(u)).id)
})

test('pair by code, then resolve by yandexUserId', async () => {
  const u = await createUser('p1@a.local')
  const g = await u.client.collection('groups').create({ name: 'Дом' })
  const { code } = await issueCode(u)
  const r = await post('pair', { code, yandexUserId: 'ya-p1', applicationId: 'app-p1' })
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true })

  const l = await link(u)
  expect(l.pairing_code).toBe('')
  expect(l.yandex_user_id).toBe('ya-p1')

  const res = await post('resolve', { yandexUserId: 'ya-p1' })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ userId: u.id, groupId: g.id })
})

test('a code works once', async () => {
  const u = await createUser('p2@a.local')
  const { code } = await issueCode(u)
  expect((await post('pair', { code, yandexUserId: 'ya-p2' })).status).toBe(200)
  const again = await post('pair', { code, yandexUserId: 'ya-p2-other' })
  expect(again.status).toBe(404)
  expect((await again.json()).data.code.code).toBe('bad_code')
})

test('unknown code -> 404 bad_code', async () => {
  const r = await post('pair', { code: '0000', yandexUserId: 'ya-x' })
  expect(r.status).toBe(404)
  expect((await r.json()).data.code.code).toBe('bad_code')
})

test('expired code -> 404 bad_code', async () => {
  const u = await createUser('p3@a.local')
  const { code } = await issueCode(u)
  const l = await link(u)
  await pb.superuser.collection('alice_links').update(l.id, { code_expires_at: '2020-01-01 00:00:00.000Z' })
  const r = await post('pair', { code, yandexUserId: 'ya-p3' })
  expect(r.status).toBe(404)
  expect((await r.json()).data.code.code).toBe('bad_code')
  expect((await post('resolve', { yandexUserId: 'ya-p3' })).status).toBe(404)
})

test('pair needs a yandexUserId or applicationId', async () => {
  const u = await createUser('p4@a.local')
  const { code } = await issueCode(u)
  expect((await post('pair', { code })).status).toBe(400)
  // the code was not burnt by the bad request
  expect((await post('pair', { code, applicationId: 'app-p4' })).status).toBe(200)
})

test('re-pairing the same Yandex user moves it to the new account', async () => {
  const a = await createUser('p5a@a.local')
  const b = await createUser('p5b@a.local')
  await pair(a, { yandexUserId: 'ya-shared' })
  await pair(b, { yandexUserId: 'ya-shared' })
  const res = await post('resolve', { yandexUserId: 'ya-shared' })
  expect((await res.json()).userId).toBe(b.id)
})

test('resolve falls back to applicationId; yandexUserId wins when both match', async () => {
  const a = await createUser('r1a@a.local')
  const b = await createUser('r1b@a.local')
  await pair(a, { applicationId: 'app-r1a' })
  await pair(b, { yandexUserId: 'ya-r1b' })

  const byApp = await post('resolve', { yandexUserId: 'ya-unknown', applicationId: 'app-r1a' })
  expect(byApp.status).toBe(200)
  expect((await byApp.json()).userId).toBe(a.id)

  const both = await post('resolve', { yandexUserId: 'ya-r1b', applicationId: 'app-r1a' })
  expect((await both.json()).userId).toBe(b.id)

  expect((await post('resolve', { yandexUserId: 'nope', applicationId: 'nope' })).status).toBe(404)
  expect((await post('resolve', {})).status).toBe(404)
})

test('resolve falls back to the default group when the target group is gone', async () => {
  const u = await createUser('r2@a.local')
  const g = await u.client.collection('groups').create({ name: 'Исчезнет' })
  await pair(u, { yandexUserId: 'ya-r2' })
  const m = await pb.superuser.collection('memberships').getFirstListItem(`group = "${g.id}" && user = "${u.id}"`)
  await pb.superuser.collection('memberships').delete(m.id)
  const res = await post('resolve', { yandexUserId: 'ya-r2' })
  expect((await res.json()).groupId).toBe((await personalGroup(u)).id)
})

test('ingest writes source=alice, created_by=paired user, in the target group; idempotent per opId', async () => {
  const u = await createUser('i1@a.local')
  const g = await u.client.collection('groups').create({ name: 'Дом' })
  await pair(u, { yandexUserId: 'ya-i1' })

  const body = { yandexUserId: 'ya-i1', opId: 'alice-op-1', items: [{ text: 'Молоко', qty: '2', list: 'shopping' }, { text: 'Позвонить маме', list: 'todo' }] }
  const r = await post('ingest', body)
  expect(r.status).toBe(200)
  const out = await r.json()
  expect(out.items).toHaveLength(2)
  for (const it of out.items) {
    expect(it.source).toBe('alice')
    expect(it.created_by).toBe(u.id)
    expect(it.group).toBe(g.id)
  }

  const ev = await pb.superuser.collection('item_events').getFullList({ filter: `item = "${out.items[0].id}"` })
  expect(ev.map((e) => [e.action, e.user])).toEqual([['created', u.id]])

  const again = await (await post('ingest', body)).json()
  expect(again.items.map((i: { id: string }) => i.id)).toEqual(out.items.map((i: { id: string }) => i.id))
  const all = await pb.superuser.collection('items').getFullList({ filter: `group = "${g.id}"` })
  expect(all).toHaveLength(2)
})

test('ingest dedups against existing items and attributes the change to the paired user', async () => {
  const u = await createUser('i2@a.local')
  const g = await u.client.collection('groups').create({ name: 'Дом' })
  const first = await u.client.collection('items').create({ group: g.id, list: 'shopping', text: 'Хлеб', done: true })
  await pair(u, { applicationId: 'app-i2' })

  const r = await post('ingest', { applicationId: 'app-i2', opId: 'alice-op-2', items: [{ text: 'хлеб', list: 'shopping' }] })
  expect(r.status).toBe(200)
  const out = await r.json()
  expect(out.items[0].id).toBe(first.id)
  expect(out.items[0].done).toBe(false)
  const ev = await pb.superuser.collection('item_events').getFullList({ filter: `item = "${first.id}" && action = "undone"` })
  expect(ev.map((e) => e.user)).toEqual([u.id])
})

test('ingest for an unpaired speaker -> 404', async () => {
  const r = await post('ingest', { yandexUserId: 'ya-nobody', opId: 'alice-op-3', items: [{ text: 'Чай', list: 'shopping' }] })
  expect(r.status).toBe(404)
})

test('ingest validates the body', async () => {
  const u = await createUser('i3@a.local')
  await pair(u, { yandexUserId: 'ya-i3' })
  expect((await post('ingest', { yandexUserId: 'ya-i3', items: [{ text: 'Чай', list: 'shopping' }] })).status).toBe(400)
  expect((await post('ingest', { yandexUserId: 'ya-i3', opId: 'x', items: 'no' })).status).toBe(400)
  expect((await post('ingest', { yandexUserId: 'ya-i3', opId: 'x', items: [{ text: '', list: 'shopping' }] })).status).toBe(400)
  expect((await post('ingest', { yandexUserId: 'ya-i3', opId: 'x', items: [{ text: 'Чай', list: 'other' }] })).status).toBe(400)
})

test('secret routes: 401 without or with a wrong secret', async () => {
  for (const path of ['pair', 'resolve', 'ingest']) {
    expect((await post(path, { code: '1234', yandexUserId: 'a', opId: 'o', items: [] }, { secret: null })).status).toBe(401)
    expect((await post(path, { code: '1234', yandexUserId: 'a', opId: 'o', items: [] }, { secret: 'wrong' })).status).toBe(401)
  }
})

test('user can change target_group to a group they belong to', async () => {
  const u = await createUser('u1@a.local')
  const g = await u.client.collection('groups').create({ name: 'Новая' })
  await issueCode(u)
  const l = await link(u)
  const personal = await personalGroup(u)
  const upd = await u.client.collection('alice_links').update(l.id, { target_group: personal.id })
  expect(upd.target_group).toBe(personal.id)
  const back = await u.client.collection('alice_links').update(l.id, { target_group: g.id })
  expect(back.target_group).toBe(g.id)
})

test('user cannot point target_group at a foreign group', async () => {
  const u = await createUser('u2@a.local')
  const other = await createUser('u2o@a.local')
  const foreign = await other.client.collection('groups').create({ name: 'Чужая' })
  await issueCode(u)
  const l = await link(u)
  const before = l.target_group
  const err = await u.client.collection('alice_links').update(l.id, { target_group: foreign.id }).catch((e) => e)
  expect(err.status).toBeGreaterThanOrEqual(400)
  expect(err.status).toBeLessThan(500)
  expect((await link(u)).target_group).toBe(before)
})

test('user cannot change anything but target_group', async () => {
  const u = await createUser('u3@a.local')
  const other = await createUser('u3o@a.local')
  await pair(u, { yandexUserId: 'ya-u3' })
  const l = await link(u)
  for (const patch of [
    { yandex_user_id: 'hijack' },
    { application_id: 'hijack' },
    { pairing_code: '9999' },
    { code_expires_at: '2099-01-01 00:00:00.000Z' },
    { user: other.id },
  ]) {
    await expect(u.client.collection('alice_links').update(l.id, patch)).rejects.toMatchObject({ status: expect.any(Number) })
  }
  const after = await link(u)
  expect(after.yandex_user_id).toBe('ya-u3')
  expect(after.user).toBe(u.id)
  expect(after.pairing_code).toBe('')
})
