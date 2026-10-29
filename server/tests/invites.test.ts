import { afterAll, beforeAll, expect, test } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import PocketBase from 'pocketbase'
import { startPb, type Pb } from './setup'
import { createUser, type TestUser } from './helpers'

let pb: Pb
beforeAll(async () => {
  pb = await startPb()
})
afterAll(async () => {
  await pb?.stop()
})

interface Mail {
  to: string
  subject: string
  html: string
}

function mails(): Mail[] {
  if (!existsSync(pb.mailLog)) return []
  return readFileSync(pb.mailLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
}

const api = (path: string, init: { user?: TestUser; body?: unknown; method?: string } = {}) =>
  fetch(`${pb.url}${path}`, {
    method: init.method ?? (init.body !== undefined || init.user ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(init.user ? { Authorization: init.user.client.authStore.token } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

const start = (email: string, inviteToken?: string) => api('/api/buylist/auth/start', { body: { email, inviteToken } })

async function newGroup(owner: TestUser, name = 'Семья') {
  return owner.client.collection('groups').create({ name })
}

async function linkInvite(user: TestUser, groupId: string) {
  const r = await api(`/api/buylist/groups/${groupId}/invites`, { user, body: {} })
  expect(r.status).toBe(200)
  return (await r.json()) as { token: string; url: string; expiresAt: string }
}

async function userByEmail(email: string) {
  const rows = await pb.superuser.collection('users').getFullList({ filter: `email = "${email}"` })
  return rows[0]
}

async function groupsOf(userId: string): Promise<string[]> {
  const rows = await pb.superuser.collection('memberships').getFullList({ filter: `user = "${userId}"` })
  return rows.map((m) => m.group)
}

/** Sets invite fields directly (superuser), e.g. to simulate expiry. */
async function patchInvite(token: string, data: Record<string, unknown>) {
  const inv = await pb.superuser.collection('invites').getFirstListItem(`token = "${token}"`)
  await pb.superuser.collection('invites').update(inv.id, data)
}

test('auth/start without invite -> 403 invite_required, no user created', async () => {
  const r = await start('stranger@i.local')
  expect(r.status).toBe(403)
  const body = await r.json()
  expect(body.data.code.code).toBe('invite_required')
  expect(await userByEmail('stranger@i.local')).toBeUndefined()
  // an unknown token is the same as no invite
  expect((await start('stranger@i.local', 'x'.repeat(24))).status).toBe(403)
  expect(await userByEmail('stranger@i.local')).toBeUndefined()
})

test('auth/start with valid link token creates user; then accept makes him member', async () => {
  const owner = await createUser('owner1@i.local')
  const g = await newGroup(owner)
  const inv = await linkInvite(owner, g.id)
  expect(inv.token).toMatch(/^[a-zA-Z0-9]{24}$/)
  expect(inv.url).toBe(`http://test.local/i/${inv.token}`)
  const days = (new Date(inv.expiresAt.replace(' ', 'T')).getTime() - Date.now()) / 86_400_000
  expect(days).toBeGreaterThan(6.9)
  expect(days).toBeLessThan(7.1)

  const r = await start('Newbie@I.local', inv.token)
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true })

  const u = await userByEmail('newbie@i.local')
  expect(u).toMatchObject({ verified: true, name: 'newbie' })
  // personal group exists, the invited group not yet
  const personal = await pb.superuser.collection('groups').getFullList({ filter: `owner = "${u.id}" && is_personal = true` })
  expect(personal).toHaveLength(1)
  expect(await groupsOf(u.id)).toEqual([personal[0].id])

  // second start for an existing user needs no invite
  expect((await start('newbie@i.local')).status).toBe(200)

  const client = await pb.superuser.collection('users').impersonate(u.id, 3600)
  const newbie: TestUser = { id: u.id, email: u.email, client }
  const acc = await api(`/api/buylist/invites/${inv.token}/accept`, { user: newbie, body: {} })
  expect(acc.status).toBe(200)
  expect(await acc.json()).toEqual({ groupId: g.id })
  expect(await groupsOf(u.id)).toContain(g.id)
  // accepting again is harmless
  expect((await api(`/api/buylist/invites/${inv.token}/accept`, { user: newbie, body: {} })).status).toBe(200)
})

test('auth/start with expired or revoked token -> 403', async () => {
  const owner = await createUser('owner2@i.local')
  const g = await newGroup(owner)

  const a = await linkInvite(owner, g.id)
  await patchInvite(a.token, { expires_at: '2020-01-01 00:00:00.000Z' })
  expect((await start('late@i.local', a.token)).status).toBe(403)
  expect(await userByEmail('late@i.local')).toBeUndefined()

  const b = await linkInvite(owner, g.id) // expired one is not reused
  expect(b.token).not.toBe(a.token)
  await patchInvite(b.token, { revoked: true })
  expect((await start('revoked@i.local', b.token)).status).toBe(403)
  expect(await userByEmail('revoked@i.local')).toBeUndefined()
})

test('email invite: mail logged with url; auth/start with that email creates user; claim-email joins the group', async () => {
  const owner = await createUser('owner3@i.local')
  const g = await newGroup(owner, 'Дача <&>')
  const r = await api(`/api/buylist/groups/${g.id}/invites/email`, { user: owner, body: { email: 'Guest@I.local' } })
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ ok: true })

  const inv = await pb.superuser.collection('invites').getFirstListItem(`email = "guest@i.local"`)
  expect(inv.group).toBe(g.id)
  const sent = mails().filter((m) => m.to === 'guest@i.local')
  expect(sent).toHaveLength(1)
  expect(sent[0].subject).toBe('Приглашение в список «Дача <&>»')
  expect(sent[0].html).toContain(`http://test.local/i/${inv.token}`)
  expect(sent[0].html).toContain('Дача &lt;&amp;&gt;')

  // no token needed: the invite is bound to the email
  expect((await start('guest@i.local')).status).toBe(200)
  const u = await userByEmail('guest@i.local')
  expect(u).toBeTruthy()

  const client = await pb.superuser.collection('users').impersonate(u.id, 3600)
  const guest: TestUser = { id: u.id, email: u.email, client }
  const c = await api('/api/buylist/invites/claim-email', { user: guest, body: {} })
  expect(c.status).toBe(200)
  expect(await c.json()).toEqual({ groupIds: [g.id] })
  expect(await groupsOf(u.id)).toContain(g.id)

  // nothing to claim for somebody else
  const other = await createUser('other3@i.local')
  const c2 = await api('/api/buylist/invites/claim-email', { user: other, body: {} })
  expect(await c2.json()).toEqual({ groupIds: [] })
})

test('email invite that was revoked or expired is not honored', async () => {
  const owner = await createUser('owner3b@i.local')
  const g = await newGroup(owner)
  await api(`/api/buylist/groups/${g.id}/invites/email`, { user: owner, body: { email: 'gone@i.local' } })
  const inv = await pb.superuser.collection('invites').getFirstListItem(`email = "gone@i.local"`)
  await patchInvite(inv.token, { revoked: true })
  expect((await start('gone@i.local')).status).toBe(403)
  expect(await userByEmail('gone@i.local')).toBeUndefined()
})

test('creating link invite twice returns the same token', async () => {
  const owner = await createUser('owner4@i.local')
  const member = await createUser('member4@i.local')
  const g = await newGroup(owner)
  await pb.superuser.collection('memberships').create({ group: g.id, user: member.id })

  const a = await linkInvite(owner, g.id)
  const b = await linkInvite(member, g.id)
  expect(b.token).toBe(a.token)
  expect(b.expiresAt).toBe(a.expiresAt)

  // fewer than a day left -> a fresh one
  await patchInvite(a.token, { expires_at: new Date(Date.now() + 3_600_000).toISOString().replace('T', ' ') })
  const c = await linkInvite(owner, g.id)
  expect(c.token).not.toBe(a.token)
})

test('only members can create invites; invite for personal group -> 403', async () => {
  const owner = await createUser('owner5@i.local')
  const stranger = await createUser('stranger5@i.local')
  const g = await newGroup(owner)

  expect((await api(`/api/buylist/groups/${g.id}/invites`, { user: stranger, body: {} })).status).toBe(403)
  expect((await api(`/api/buylist/groups/${g.id}/invites/email`, { user: stranger, body: { email: 'x@i.local' } })).status).toBe(403)
  expect((await api(`/api/buylist/groups/${g.id}/invites`, { body: {} })).status).toBe(401)

  const personal = await owner.client.collection('groups').getFirstListItem('is_personal = true')
  expect((await api(`/api/buylist/groups/${personal.id}/invites`, { user: owner, body: {} })).status).toBe(403)
  expect((await api(`/api/buylist/groups/${personal.id}/invites/email`, { user: owner, body: { email: 'x@i.local' } })).status).toBe(403)

  // malformed email
  expect((await api(`/api/buylist/groups/${g.id}/invites/email`, { user: owner, body: { email: 'nope' } })).status).toBe(400)
  expect((await api(`/api/buylist/groups/${g.id}/invites/email`, { user: owner, body: {} })).status).toBe(400)
})

test('revoke only by owner; accept after revoke -> 410', async () => {
  const owner = await createUser('owner6@i.local')
  const member = await createUser('member6@i.local')
  const joiner = await createUser('joiner6@i.local')
  const g = await newGroup(owner)
  await pb.superuser.collection('memberships').create({ group: g.id, user: member.id })
  const inv = await linkInvite(owner, g.id)

  expect((await api(`/api/buylist/invites/${inv.token}/revoke`, { user: member, body: {} })).status).toBe(403)
  expect((await api(`/api/buylist/invites/${'z'.repeat(24)}/revoke`, { user: owner, body: {} })).status).toBe(404)
  expect((await api(`/api/buylist/invites/${inv.token}/revoke`, { user: owner, body: {} })).status).toBe(200)

  const acc = await api(`/api/buylist/invites/${inv.token}/accept`, { user: joiner, body: {} })
  expect(acc.status).toBe(410)
  expect((await acc.json()).data.code.code).toBe('invite_invalid')
  expect(await groupsOf(joiner.id)).not.toContain(g.id)

  // expired and unknown tokens are 410 too
  const inv2 = await linkInvite(owner, g.id)
  await patchInvite(inv2.token, { expires_at: '2020-01-01 00:00:00.000Z' })
  expect((await api(`/api/buylist/invites/${inv2.token}/accept`, { user: joiner, body: {} })).status).toBe(410)
  expect((await api(`/api/buylist/invites/${'z'.repeat(24)}/accept`, { user: joiner, body: {} })).status).toBe(410)
  expect((await api(`/api/buylist/invites/${inv2.token}/accept`, { body: {} })).status).toBe(401)
})

test('GET invites/{token} reports group name and validity', async () => {
  const owner = await createUser('owner7@i.local')
  const g = await newGroup(owner, 'Родные')
  const inv = await linkInvite(owner, g.id)

  expect(await (await api(`/api/buylist/invites/${inv.token}`)).json()).toEqual({ groupName: 'Родные', valid: true })
  await patchInvite(inv.token, { revoked: true })
  expect(await (await api(`/api/buylist/invites/${inv.token}`)).json()).toEqual({ groupName: 'Родные', valid: false })
  expect(await (await api(`/api/buylist/invites/${'z'.repeat(24)}`)).json()).toEqual({ groupName: '', valid: false })
})

test('GET /i/{token} returns html with group name and buylist://join?token=', async () => {
  const owner = await createUser('owner8@i.local')
  const g = await newGroup(owner, 'Семья <b>&</b>')
  const inv = await linkInvite(owner, g.id)

  const r = await fetch(`${pb.url}/i/${inv.token}`)
  expect(r.status).toBe(200)
  expect(r.headers.get('content-type')).toContain('text/html')
  const html = await r.text()
  expect(html).toContain('Семья &lt;b&gt;&amp;&lt;/b&gt;')
  expect(html).not.toContain('<b>&</b>')
  expect(html).toContain(`buylist://join?token=${inv.token}`)
  expect(html).toContain('Открыть в приложении')
  expect(html).toContain('Скачать приложение')
  expect(html).toContain('http://test.local/apk/buylist.apk')
  expect(html).not.toMatch(/href="\/apk/)

  await patchInvite(inv.token, { revoked: true })
  const dead = await fetch(`${pb.url}/i/${inv.token}`)
  expect(dead.status).toBe(200)
  expect(await dead.text()).not.toContain('buylist://join')
  expect((await fetch(`${pb.url}/i/${'z'.repeat(24)}`)).status).toBe(404)
})

test('OTP flow works for created user', async () => {
  const owner = await createUser('owner9@i.local')
  const g = await newGroup(owner)
  const inv = await linkInvite(owner, g.id)
  expect((await start('otp@i.local', inv.token)).status).toBe(200)

  const client = new PocketBase(pb.url)
  client.autoCancellation(false)
  const { otpId } = await client.collection('users').requestOTP('otp@i.local')
  expect(otpId).toBeTruthy()

  // PocketBase sends the OTP mail in the background, so wait for it to reach the log
  let mail: Mail | undefined
  for (let i = 0; i < 50 && !mail; i++) {
    mail = mails().filter((m) => m.to === 'otp@i.local').at(-1)
    if (!mail) await new Promise((r) => setTimeout(r, 100))
  }
  expect(mail).toBeTruthy()
  mail = mail!
  expect(mail.subject).toBe('Код входа в Buy list')
  const code = mail.html.match(/Твой код: (\d{6})/)?.[1]
  expect(code).toBeTruthy()

  const auth = await client.collection('users').authWithOTP(otpId, code!)
  expect(auth.token).toBeTruthy()
  expect(auth.record.email).toBe('otp@i.local')
})
