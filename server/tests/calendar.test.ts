import { afterEach, beforeEach, expect, test } from 'vitest'
import { createUser, type TestUser } from './helpers'
import { startPb, SECRET, type Pb } from './setup'
import { startStubN8n, type StubN8n } from './stub-n8n'

const ROOT = '/api/buylist/google-calendar'
const MINUTE = 60_000
const DAY = '2037-01-15'
const TITLE = 'Позвонить в сервис'
let google: StubN8n
let pb: Pb
let now: number
let calendars: Map<string, string>
let events: Map<string, any>
let failAfterInsert: boolean
let revoked: boolean

beforeEach(async () => {
  now = Date.now() + MINUTE
  calendars = new Map()
  events = new Map()
  failAfterInsert = false
  revoked = false
  google = await startStubN8n(({ method, path, headers, body }) => {
    if (path === '/token') {
      const form = new URLSearchParams(String(body))
      if (form.get('grant_type') === 'authorization_code') {
        const code = form.get('code')
        return [200, { access_token: `access-${code}`, refresh_token: `refresh-${code}`, scope: 'https://www.googleapis.com/auth/calendar.app.created' }]
      }
      const refresh = form.get('refresh_token')
      if (revoked || !refresh?.startsWith('refresh-')) return [400, { error: 'invalid_grant' }]
      return [200, { access_token: refresh.replace('refresh-', 'access-') }]
    }
    const owner = String(headers.authorization).replace('Bearer access-', '')
    if (method === 'POST' && path === '/calendar/v3/calendars') {
      expect(body).toEqual({ summary: 'Buy List', timeZone: 'Europe/Moscow' })
      const id = `calendar-${owner}`
      calendars.set(id, owner)
      return [200, { id }]
    }
    const [, calendar, resource, eventId] = /^\/calendar\/v3\/calendars\/([^/]+)(?:\/(events)(?:\/([^/]+))?)?$/.exec(path) ?? []
    if (calendars.get(calendar) !== owner) return [404, {}]
    if (!resource) return [200, { id: calendar }]
    const event = body as { id?: string; start?: { dateTime: string } }
    const key = `${calendar}/${eventId ?? event.id}`
    if (method === 'DELETE') {
      if (!events.delete(key)) return [410, {}]
      return [204, {}]
    }
    if (method === 'PATCH' && !events.has(key)) return [404, {}]
    if (method === 'POST' && events.has(key)) return [409, { error: { errors: [{ reason: 'duplicate' }] } }]
    events.set(key, { ...event, id: eventId ?? event.id, calendar })
    if (failAfterInsert && method === 'POST') return [503, {}]
    return [200, events.get(key)]
  })
  const testGoogle = `const { config, googleClient } = require(__hooks + '/lib/googleCalendar.js')
    const settings = config()
    const google = googleClient(settings, (request) => $http.send({ ...request, url: request.url.replace(/^https:\\/\\/[^/]+/, ${JSON.stringify(google.url)}) }))`
  pb = await startPb({
    env: {
      PUBLIC_BASE_URL: 'https://test.local', BUYLIST_GOOGLE_CLIENT_ID: 'test-client',
      BUYLIST_GOOGLE_CLIENT_SECRET: 'test-client-secret', BUYLIST_GOOGLE_TOKEN_KEY: 'a'.repeat(32),
    },
    extraHooks: `
      routerAdd('POST', '/api/test/google/callback', (e) => {
        ${testGoogle}
        const { finishConnection } = require(__hooks + '/lib/calendarConnection.js')
        return e.json(200, { ok: finishConnection(e.app, settings, google, e.requestInfo().body) })
      }, $apis.requireSuperuserAuth())
      routerAdd('POST', '/api/test/google/sync', (e) => {
        ${testGoogle}
        const { syncReminders } = require(__hooks + '/lib/calendarReminders.js')
        try {
          syncReminders(e.app, settings, google, Number(e.requestInfo().body.now))
          return e.json(200, { ok: true })
        } catch (error) {
          return e.json(200, { error: String(error), stack: error.stack })
        }
      }, $apis.requireSuperuserAuth())
      routerAdd('POST', '/api/test/google/transport', (e) => {
        const { config, googleClient } = require(__hooks + '/lib/googleCalendar.js')
        const settings = config()
        const timeouts = []
        const failing = googleClient(settings, (request) => {
          timeouts.push(request.timeout)
          throw new Error('context deadline exceeded ' + request.headers.Authorization + ' ' + settings.clientSecret)
        })
        const create = failing.createCalendar('test-access-token')
        const exchange = failing.exchange('test-oauth-code')
        return e.json(200, { create, exchange, timeouts })
      }, $apis.requireSuperuserAuth())
      cronRemove('buylist-calendar')`,
  })
})

afterEach(async () => {
  await pb?.stop()
  await google?.stop()
})

async function begin(user: TestUser) {
  const { authorizationUrl } = await user.client.send(`${ROOT}/connect`, { method: 'POST' })
  return new URL(authorizationUrl)
}

async function finish(url: URL, code: string, error?: string) {
  return pb.superuser.send('/api/test/google/callback', { method: 'POST', body: { state: url.searchParams.get('state'), code, error } })
}

async function connect(user: TestUser, code: string) {
  expect(await finish(await begin(user), code)).toEqual({ ok: true })
}

async function tick(minutes = 1) {
  now += minutes * MINUTE
  expect(await pb.superuser.send('/api/test/google/sync', { method: 'POST', body: { now } })).toEqual({ ok: true })
}

function task(phrase = 'завтра', date = DAY, time = '09:00') {
  return { text: `${TITLE} ${phrase}`, list: 'todo', reminder: { phrase, date, time } }
}

function ingest(user: TestUser, groupId: string, opId: string, items = [task()]) {
  return user.client.send('/api/buylist/ingest', { method: 'POST', body: { groupId, opId, items } })
}

test('calendar creation gets a longer timeout and transport errors expose only a fixed code', async () => {
  const result = await pb.superuser.send('/api/test/google/transport', { method: 'POST' })
  expect(result).toEqual({
    create: { status: 0, json: {}, diagnostic: 'timeout' },
    exchange: { status: 0, json: {}, diagnostic: 'timeout' },
    timeouts: [25, 7],
  })
})

test('connect uses one-time state, keeps credentials private, and reuses the calendar on reconnect', async () => {
  const a = await createUser('author@test.local')
  const b = await createUser('stranger@test.local')
  const url = await begin(a)
  expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    access_type: 'offline', scope: 'https://www.googleapis.com/auth/calendar.app.created',
    redirect_uri: `https://test.local${ROOT}/callback`,
  })
  expect(await finish(url, 'a')).toEqual({ ok: true })
  expect(await finish(url, 'b')).toEqual({ ok: false })
  expect(await a.client.send(`${ROOT}/status`)).toEqual({ status: 'connected' })
  expect(await b.client.send(`${ROOT}/status`)).toEqual({ status: 'disconnected' })
  const link = await pb.superuser.collection('calendar_links').getFirstListItem(`user="${a.id}"`)
  expect(link.refresh_token).toBeTruthy()
  expect(link.refresh_token).not.toContain('refresh-a')
  await expect(b.client.collection('calendar_links').getOne(link.id)).rejects.toMatchObject({ status: 403 })
  await a.client.send(`${ROOT}/connection`, { method: 'DELETE' })
  expect(await a.client.send(`${ROOT}/status`)).toEqual({ status: 'disconnected' })
  await connect(a, 'a')
  expect(google.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/calendars'))).toHaveLength(1)
  const denied = await begin(b)
  const deniedCallback = await fetch(`${pb.url}${ROOT}/callback?state=${denied.searchParams.get('state')}&error=access_denied`)
  expect(deniedCallback.status).toBe(400)
  expect(deniedCallback.headers.get('cache-control')).toBe('no-store')
  expect(await deniedCallback.text()).toContain('<code>consent-access_denied</code>')
  expect(await finish(denied, '', 'access_denied')).toEqual({ ok: false })
  expect(await finish(denied, 'b')).toEqual({ ok: false })
})

test('a group date reaches both Google calendars and Alice can reschedule both', async () => {
  const a = await createUser('android@test.local')
  const b = await createUser('alice@test.local')
  const group = await a.client.collection('groups').create({ name: 'Семья' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: b.id })
  await pb.superuser.collection('alice_links').create({ user: b.id, yandex_user_id: 'alice-member', target_group: group.id })
  await connect(a, 'android')
  await connect(b, 'alice')
  const { items: [item] } = await ingest(a, group.id, 'android-op')
  const replay = await ingest(a, group.id, 'android-op', [task('послезавтра', '2037-01-16')])
  expect(replay.items[0].id).toBe(item.id)
  await tick()
  expect([...events.values()].map((event) => event.calendar).sort()).toEqual(['calendar-alice', 'calendar-android'])
  const original = [...events.keys()]
  const alice = await fetch(`${pb.url}/api/buylist/alice/ingest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Buylist-Secret': SECRET },
    body: JSON.stringify({ opId: 'alice-op', yandexUserId: 'alice-member', items: [task('16 января', '2037-01-16')] }),
  })
  expect((await alice.json()).items[0].id).toBe(item.id)
  await tick()
  expect([...events.keys()]).toEqual(original)
  expect([...events.values()]).toEqual(expect.arrayContaining(['calendar-android', 'calendar-alice'].map((calendar) => expect.objectContaining({
    calendar, summary: TITLE,
    start: { dateTime: '2037-01-16T06:00:00.000Z', timeZone: 'Europe/Moscow' },
    end: { dateTime: '2037-01-16T06:15:00.000Z', timeZone: 'Europe/Moscow' },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] },
  }))))
  await b.client.collection('items').update(item.id, { done: true })
  await tick()
  expect(events.size).toBe(0)
  await b.client.collection('items').update(item.id, { done: false })
  await tick()
  expect(events.size).toBe(2)
  expect([...events.keys()].every((key) => !original.includes(key))).toBe(true)
  await a.client.collection('items').update(item.id, { deleted: true })
  await tick()
  expect(events.size).toBe(0)
  await a.client.collection('items').update(item.id, { deleted: false })
  await tick()
  expect(events.size).toBe(2)
  await a.client.send(`/api/buylist/groups/${group.id}/members/${b.id}/remove`, { method: 'POST' })
  now = Date.parse('2037-01-16T06:00:00Z')
  await tick()
  expect([...events.values()].map((event) => event.calendar)).toEqual(['calendar-android'])
})

test('a future group date is synced when a member joins or connects Google later', async () => {
  const author = await createUser('group-author@test.local')
  const member = await createUser('group-member@test.local')
  const newcomer = await createUser('group-newcomer@test.local')
  const group = await author.client.collection('groups').create({ name: 'Дом' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: member.id })
  await connect(newcomer, 'newcomer')
  await ingest(author, group.id, 'group-date')
  await tick()
  expect(events.size).toBe(0)
  await connect(member, 'member')
  await tick()
  expect([...events.values()].map((event) => event.calendar)).toEqual(['calendar-member'])
  await pb.superuser.collection('memberships').create({ group: group.id, user: newcomer.id })
  await tick()
  expect([...events.values()].map((event) => event.calendar).sort()).toEqual(['calendar-member', 'calendar-newcomer'])
})

test('editing a group task text can add, change and remove its calendar date', async () => {
  const author = await createUser('edit-author@test.local')
  const member = await createUser('edit-member@test.local')
  const group = await author.client.collection('groups').create({ name: 'Дом' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: member.id })
  await connect(member, 'editor')
  const items = member.client.collection('items')
  const item = await author.client.collection('items').create({ group: group.id, list: 'todo', text: TITLE, source: 'text' })
  await items.update(item.id, { text: `${TITLE} 20 января 2037` })
  await tick()
  const [id] = events.keys()
  expect(events.get(id)?.start.dateTime).toBe('2037-01-20T06:00:00.000Z')
  await items.update(item.id, { text: `${TITLE} 21 января 2037` })
  await tick()
  expect(events.get(id)?.start.dateTime).toBe('2037-01-21T06:00:00.000Z')
  await items.update(item.id, { text: 'Позвонить мастеру 21 января 2037' })
  await tick()
  expect(events.get(id)?.summary).toBe('Позвонить мастеру')
  await items.update(item.id, { text: TITLE })
  await tick()
  expect(events.size).toBe(0)
})

test('reconnecting a different Google account keeps existing deliveries on their original calendar', async () => {
  const author = await createUser('changed-google@test.local')
  const group = await author.client.collection('groups').create({ name: 'Дом' })
  await connect(author, 'previous')
  await ingest(author, group.id, 'before-account-change')
  await tick()
  await connect(author, 'current')
  await connect(author, 'current')
  await tick()
  expect([...events.values()].map((event) => event.calendar)).toEqual(['calendar-previous'])
  await ingest(author, group.id, 'after-account-change', [{ ...task(), text: 'Отправить отчёт завтра' }])
  await tick()
  expect([...events.values()].map((event) => event.calendar).sort()).toEqual(['calendar-current', 'calendar-previous'])
})

test('a failed insert may have succeeded; retry uses the same ID and a new date moves that event', async () => {
  const a = await createUser('retry@test.local')
  const group = await a.client.collection('groups').create({ name: 'Дом' })
  await connect(a, 'retry')
  const { items: [item] } = await ingest(a, group.id, 'first')
  failAfterInsert = true
  await tick()
  const [id] = events.keys()
  expect(id).toBeTruthy()
  expect((await a.client.collection('items').getOne(item.id)).text).toBe(`${TITLE} завтра`)
  failAfterInsert = false
  await tick(5)
  const { items: [moved] } = await ingest(a, group.id, 'second', [task('послезавтра в 15:00', '2037-01-16', '15:00')])
  expect(moved.id).toBe(item.id)
  expect(moved.text).toBe(`${TITLE} послезавтра в 15:00`)
  await tick()
  expect([...events.keys()]).toEqual([id])
  expect(events.get(id).start.dateTime).toBe('2037-01-16T12:00:00.000Z')
})

test('skips disconnected, past, invalid and shopping reminders; revoked access requires reconnect', async () => {
  const a = await createUser('offline@test.local')
  const group = await a.client.collection('groups').getFirstListItem('is_personal = true')
  await ingest(a, group.id, 'disconnected')
  await connect(a, 'offline')
  await ingest(a, group.id, 'ignored', [task('31 февраля', '2037-02-31'), task('в прошлом', '2020-01-01'), { ...task(), list: 'shopping' }])
  await tick()
  expect(events.size).toBe(0)
  revoked = true
  const { items } = await ingest(a, group.id, 'revoked', [task('15 января', DAY)])
  expect(items).toHaveLength(1)
  await tick()
  expect(await a.client.send(`${ROOT}/status`)).toEqual({ status: 'reconnect_required' })
  expect(events.size).toBe(0)
})

test('rescheduling against another author’s identical text moves the original event', async () => {
  const a = await createUser('a@test.local')
  const b = await createUser('b@test.local')
  const group = await a.client.collection('groups').create({ name: 'Дом' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: b.id })
  await connect(a, 'a')
  await connect(b, 'b')
  const newDate = task('в пятницу', '2037-01-16')
  const seedLegacyReminder = async (user: TestUser, text: string, dueAt: string) => {
    const item = await pb.superuser.collection('items').create({ group: group.id, list: 'todo', text, source: 'voice', created_by: user.id })
    const link = await pb.superuser.collection('calendar_links').getFirstListItem(`user = '${user.id}'`)
    await pb.superuser.collection('calendar_reminders').create({ connection: link.id, item_id: item.id, group_id: group.id,
      task_key: 'позвонить в сервис', summary: TITLE, due_at: Date.parse(dueAt) })
    return item
  }
  await seedLegacyReminder(a, task().text, '2037-01-15T06:00:00Z')
  const sharedItem = await seedLegacyReminder(b, newDate.text, '2037-01-16T06:00:00Z')
  await tick()
  const [oldEvent] = [...events.keys()].filter((id) => id.startsWith('calendar-a/'))
  expect(oldEvent).toBeTruthy()
  const { items: [moved] } = await ingest(a, group.id, 'a-moves', [newDate])
  expect(moved.id).toBe(sharedItem.id)
  await tick()
  expect(events.size).toBe(2)
  expect(events.get(oldEvent).start.dateTime).toBe('2037-01-16T06:00:00.000Z')
  await b.client.collection('items').update(sharedItem.id, { done: true })
  await tick()
  expect(events.size).toBe(0)
})
