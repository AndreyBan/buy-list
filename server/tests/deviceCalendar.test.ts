import { afterAll, beforeAll, expect, test } from 'vitest'
import { createUser, type TestUser } from './helpers'
import { startPb, SECRET, type Pb } from './setup'

let pb: Pb
beforeAll(async () => {
  pb = await startPb({
    env: {
      PUBLIC_BASE_URL: 'https://test.local', BUYLIST_GOOGLE_CLIENT_ID: 'test-client',
      BUYLIST_GOOGLE_CLIENT_SECRET: 'test-secret', BUYLIST_GOOGLE_TOKEN_KEY: 'a'.repeat(32),
    },
    extraHooks: `cronRemove('buylist-calendar')`,
  })
})
afterAll(async () => { await pb?.stop() })

const endpoint = '/api/buylist/device-calendar'
const phone = '07515293-9f65-462e-b8d3-7c91ef0382b8'
const anotherPhone = '50ee3980-83cc-4e90-a2df-d51387b91289'
const read = (user: TestUser, deviceId = phone) => user.client.send(endpoint, { query: { deviceId } })
const enable = (user: TestUser, deviceId = phone, calendarId = '4') => user.client.send(endpoint, { method: 'PUT', body: { mode: 'device', deviceId, calendarId } })
const reminder = (phrase: string, date: string, time = '09:00') => ({
  text: `Позвонить в сервис ${phrase}`, list: 'todo', reminder: { date, time, phrase },
})

test('publishes group reminders to members’ selected devices and reconciles completion, deletion and rescheduling', async () => {
  const a = await createUser('native-a@test.local')
  const b = await createUser('native-b@test.local')
  const group = await a.client.collection('groups').create({ name: 'Дом' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: b.id })
  await pb.superuser.collection('alice_links').create({ user: a.id, yandex_user_id: 'native-alice', target_group: group.id })
  await pb.superuser.collection('calendar_links').create({ user: a.id, status: 'connected', calendar_id: 'google-calendar' })
  const original = reminder('15 января', '2037-01-15')
  const ingest = (opId: string, item: object, user = a) => user.client.send('/api/buylist/ingest', {
    method: 'POST', body: { groupId: group.id, opId, items: [item] },
  })
  const personal = await a.client.collection('groups').getFirstListItem('is_personal = true')
  await a.client.send('/api/buylist/ingest', { method: 'POST', body: { groupId: personal.id, opId: 'before-native', items: [original] } })
  expect(await read(a)).toEqual({ mode: 'google', selectedHere: false, calendarId: '', reminders: [] })
  await enable(a)
  await enable(b, phone, '9')
  expect(await read(a)).toEqual({ mode: 'device', selectedHere: true, calendarId: '4', reminders: [] })

  const alice = await fetch(`${pb.url}/api/buylist/alice/ingest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Buylist-Secret': SECRET },
    body: JSON.stringify({ opId: 'native-alice', yandexUserId: 'native-alice', items: [original] }),
  })
  expect(alice.status).toBe(200)
  const { items: [item] } = await alice.json()
  const date = Date.parse('2037-01-15T06:00:00Z')
  const first = await read(a)
  expect(first.reminders).toEqual([{ id: expect.any(String), title: 'Позвонить в сервис', startsAt: date, calendarId: '4' }])
  expect((await read(b)).reminders).toEqual([{ id: expect.any(String), title: 'Позвонить в сервис', startsAt: date, calendarId: '9' }])
  expect(await read(a, anotherPhone)).toEqual({ mode: 'device', selectedHere: false, calendarId: '', reminders: [] })
  expect((await fetch(`${pb.url}${endpoint}`)).status).toBe(401)

  await b.client.collection('items').update(item.id, { done: true })
  expect((await read(a)).reminders).toEqual([])
  expect((await read(b)).reminders).toEqual([])
  await b.client.collection('items').update(item.id, { done: false })
  expect((await read(a)).reminders).toEqual(first.reminders)
  await b.client.collection('items').update(item.id, { deleted: true })
  expect((await read(a)).reminders).toEqual([])
  await b.client.collection('items').update(item.id, { deleted: false })
  expect((await read(a)).reminders).toEqual(first.reminders)

  await enable(a, phone, '5')
  const moved = await ingest('native-reschedule', reminder('16 января в 15:00', '2037-01-16', '15:00'))
  expect(moved.items[0].id).toBe(item.id)
  await ingest('native-reschedule', original) // opId replay
  const movedReminder = { ...first.reminders[0], startsAt: Date.parse('2037-01-16T12:00:00Z') }
  expect((await read(a)).reminders).toEqual([movedReminder])
  expect((await read(b)).reminders).toEqual([{ ...movedReminder, id: expect.any(String), calendarId: '9' }])
  await a.client.send(endpoint, { method: 'PUT', body: { mode: 'google' } })
  expect(await read(a)).toEqual({ mode: 'google', selectedHere: false, calendarId: '', reminders: [movedReminder] })
  const cloudItem = { ...original, text: 'Отправить отчёт 15 января' }
  await ingest('after-switch', cloudItem)
  expect((await read(a)).reminders).toEqual([movedReminder])
  expect((await pb.superuser.collection('calendar_reminders').getFullList()).map((row) => row.summary))
    .toEqual(['Позвонить в сервис', 'Отправить отчёт'])

  expect((await read(b)).reminders).toHaveLength(2)
  await a.client.send(`/api/buylist/groups/${group.id}/members/${b.id}/remove`, { method: 'POST' })
  expect((await read(b)).reminders).toEqual([])
})

test('a manually entered group date reaches a member who enables Android calendar sync later', async () => {
  const author = await createUser('group-typed-author@test.local')
  const member = await createUser('group-typed-member@test.local')
  const outsider = await createUser('group-typed-outsider@test.local')
  const group = await author.client.collection('groups').create({ name: 'Дом' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: member.id })
  await enable(outsider)
  await author.client.collection('items').create({ group: group.id, list: 'todo', source: 'text', text: 'Отправить отчёт 20 января 2037' })
  await enable(member)
  expect((await read(member)).reminders).toEqual([
    { id: expect.any(String), title: 'Отправить отчёт', startsAt: Date.parse('2037-01-20T06:00:00Z'), calendarId: '4' },
  ])
  expect((await read(outsider)).reminders).toEqual([])
})

test('a typed group task with a dotted clock time reaches both phones', async () => {
  const author = await createUser('dotted-time-author@test.local')
  const member = await createUser('dotted-time-member@test.local')
  const group = await author.client.collection('groups').create({ name: 'Работа' })
  await pb.superuser.collection('memberships').create({ group: group.id, user: member.id })
  await enable(author)
  await enable(member, anotherPhone, '9')

  const item = await author.client.collection('items').create({
    group: group.id, list: 'todo', source: 'text', text: '19.12.2037 в 17.00 корпоратив',
  })
  const expected = { id: expect.any(String), title: 'корпоратив', startsAt: Date.parse('2037-12-19T14:00:00Z') }
  expect((await read(author)).reminders).toEqual([{ ...expected, calendarId: '4' }])
  const reminders = (await read(member, anotherPhone)).reminders
  expect(reminders).toEqual([{ ...expected, calendarId: '9' }])

  await author.client.collection('items').update(item.id, { text: 'В 17.05 корпоратив 19.12.2037' })
  expect((await read(member, anotherPhone)).reminders).toEqual([
    { ...reminders[0], startsAt: Date.parse('2037-12-19T14:05:00Z') },
  ])
})

test('an offline typed todo uses its original date and creates a device reminder once', async () => {
  const author = await createUser('typed-device@test.local')
  const group = await author.client.collection('groups').create({ name: 'Личные дела' })
  await enable(author)
  const day = 24 * 60 * 60 * 1000
  const entered = Date.now() - day
  const typed = {
    id: 'manualitemtest1', group: group.id, list: 'todo', source: 'text',
    text: 'Послезавтра позвонить в сервис в 15:30', created: new Date(entered).toISOString().replace('T', ' '),
  }
  const item = await author.client.collection('items').create(typed)
  expect(item.text).toBe(typed.text)
  const localDay = new Date(entered + 2 * day + 3 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const startsAt = Date.parse(`${localDay}T15:30:00+03:00`)
  const expected = [{ id: expect.any(String), title: 'позвонить в сервис', startsAt, calendarId: '4' }]
  expect((await read(author)).reminders).toEqual(expected)
  await expect(author.client.collection('items').create(typed)).rejects.toMatchObject({
    status: 400, response: { data: { id: { code: 'validation_not_unique' } } },
  })
  expect((await read(author)).reminders).toEqual(expected)
  await author.client.collection('items').update(item.id, { done: true })
  expect((await read(author)).reminders).toEqual([])
  await author.client.collection('items').update(item.id, { done: false })
  expect((await read(author)).reminders).toEqual(expected)
})

test('a typed date without time schedules for 09:00 Moscow and ignores shopping or ambiguous dates', async () => {
  const author = await createUser('typed-google@test.local')
  const group = await author.client.collection('groups').create({ name: 'Работа' })
  await pb.superuser.collection('calendar_links').create({ user: author.id, status: 'connected', calendar_id: 'typed-google' })
  const add = (text: string, list = 'todo') => author.client.collection('items').create({ group: group.id, list, source: 'text', text })
  const item = await add('Отправить отчёт 20 января 2037')
  const evening = await add('22.01.2037 в 7 вечера позвонить в сервис')
  await add('Позвонить завтра или послезавтра')
  await add('Позвонить в 18:00')
  await add('Оплатить пошлину 31 февраля 2037')
  await add('Позвонить завтра в 25:00')
  await add('Позвонить в 17.00')
  await add('Позвонить 19.12.2037 в 17.75')
  await add('Позвонить 19.12.2037 или в 17.05')
  await add('Обновить приложение до версии 2.14.1')
  await add('Сделать опись 20.01.2020')
  await add('Молоко завтра', 'shopping')
  const rows = await pb.superuser.collection('calendar_reminders').getFullList({ filter: `connection.user = '${author.id}'` })
  expect(rows).toHaveLength(2)
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ item_id: item.id, summary: 'Отправить отчёт', due_at: Date.parse('2037-01-20T06:00:00Z') }),
    expect.objectContaining({ item_id: evening.id, summary: 'позвонить в сервис', due_at: Date.parse('2037-01-22T16:00:00Z') }),
  ]))
})
