import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { openDb, type BuylistDB } from '../app/lib/db'
import type { Item } from '../app/lib/view'

let db: BuylistDB
const push = vi.hoisted(() => vi.fn())
const syncNow = vi.hoisted(() => vi.fn(async () => {}))
const pbMock = vi.hoisted(() => ({
  collection: vi.fn(() => ({ update: vi.fn(async () => ({})), create: vi.fn(async () => ({ id: 'newg' })) })),
  send: vi.fn(async () => ({})),
}))

vi.mock('../app/lib/api', () => ({ me: () => 'u1', pb: pbMock }))
vi.mock('../app/lib/session', () => ({ getDb: () => db, syncNow, flushVoiceJobs: vi.fn(async () => {}) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }))

import Index from '../app/pages/index.vue'
import { useUi } from '../app/stores/ui'

const item = (id: string, text: string, extra: Partial<Item> = {}): Item => ({
  id, group: 'p', list: 'shopping', text, qty: '', category: '', done: false, done_by: '', done_at: '',
  created_by: 'u1', source: 'text', deleted: false, created: `2026-10-29 10:00:0${id}.000Z`, updated: '', ...extra,
})

let w: VueWrapper | undefined

beforeEach(async () => {
  setActivePinia(createPinia())
  localStorage.clear()
  db = openDb(`t-${Math.random()}`)
  await db.groups.bulkPut([
    { id: 'p', name: 'ivan', is_personal: true },
    { id: 'f', name: 'Семья', is_personal: false },
  ])
  await db.items.bulkPut([
    item('1', 'Молоко'),
    item('2', 'Хлеб', { done: true }),
    item('3', 'Сыр', { done: true }),
    item('4', 'Чужой', { group: 'f', created_by: 'u2', created: '2999-01-01 00:00:00.000Z' }),
  ])
  push.mockReset()
  syncNow.mockClear()
})

afterEach(async () => {
  w?.unmount()
  w = undefined
  await db.delete()
})

async function mountPage() {
  w = mount(Index, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.text()).toContain('Молоко'))
  return w
}

const texts = (page: VueWrapper) => page.findAll('.it .text').map((t) => t.text())

describe('main screen', () => {
  test('a shared todo list can be filtered by author independently of completed items and other lists', async () => {
    await db.members.bulkPut([
      { group: 'f', user: 'u1', name: 'Иван' },
      { group: 'f', user: 'u2', name: 'Ольга' },
    ])
    await db.items.bulkPut([
      item('5', 'Позвонить', { group: 'f', list: 'todo' }),
      item('6', 'Оплатить счёт', { group: 'f', list: 'todo', created_by: 'u2' }),
      item('7', 'Отправить письмо', { group: 'f', list: 'todo', created_by: 'u2', done: true }),
      item('8', 'Старая задача', { group: 'f', list: 'todo', created_by: '' }),
    ])
    const page = await mountPage()
    const authorFilter = () => page.find('#author-filter')
    const switchList = (label: string) => page.findAll('.tab').find((b) => b.text().includes(label))!.trigger('click')

    await switchList('Дела')
    expect(authorFilter().exists()).toBe(false)
    await page.findAll('.chip').find((c) => c.text().startsWith('Семья'))!.trigger('click')
    expect(texts(page)).toEqual(['Позвонить', 'Оплатить счёт', 'Отправить письмо', 'Старая задача'])
    expect(authorFilter().exists()).toBe(true)
    expect(authorFilter().findAll('option').map((option) => option.text())).toEqual([
      'Все авторы', 'Иван', 'Ольга', 'Без автора',
    ])
    await authorFilter().setValue('u2')
    expect(texts(page)).toEqual(['Оплатить счёт', 'Отправить письмо'])

    await page.find('[aria-label="Скрыть отмеченные"]').trigger('click')
    expect(texts(page)).toEqual(['Оплатить счёт'])
    expect(page.text()).toContain('1 отмеченных скрыто')
    await authorFilter().setValue(authorFilter().get('option').element.value)
    expect(texts(page)).toEqual(['Позвонить', 'Оплатить счёт', 'Старая задача'])
    await authorFilter().setValue('')
    expect(texts(page)).toEqual(['Старая задача'])

    await switchList('Покупки')
    expect(authorFilter().exists()).toBe(false)
    expect(texts(page)).toEqual(['Чужой'])
    await switchList('Дела')
    expect(texts(page)).toEqual(['Позвонить', 'Оплатить счёт', 'Старая задача'])
  })

  test('«Убрать отмеченные» hides the done items, «Отменить» in the snackbar brings them back', async () => {
    const page = await mountPage()
    expect(texts(page)).toEqual(['Молоко', 'Хлеб', 'Сыр'])

    await page.find('[aria-label="Меню"]').trigger('click')
    const entry = page.findAll('[role=menuitem]').find((b) => b.text() === 'Убрать отмеченные')!
    await entry.trigger('click')
    await vi.waitFor(() => expect(texts(page)).toEqual(['Молоко']))
    expect(page.find('.snackbar').text()).toContain('Отменить')
    expect((await db.outbox.toArray()).filter((o) => o.kind === 'patch')).toHaveLength(2)

    await page.find('.snackbar .action').trigger('click')
    await vi.waitFor(() => expect(texts(page)).toEqual(['Молоко', 'Хлеб', 'Сыр']))
    expect(page.find('.snackbar').exists()).toBe(false)
  })

  test('«Очистить список» removes every active item in the selected list and group and can be undone', async () => {
    await db.items.bulkPut([
      item('5', 'Позвонить', { group: 'f', list: 'todo' }),
      item('6', 'Оплатить счёт', { group: 'f', list: 'todo', done: true }),
      item('7', 'Старый пункт', { group: 'f', list: 'todo', deleted: true }),
      item('8', 'Записаться к врачу', { list: 'todo' }),
    ])
    const page = await mountPage()
    await page.findAll('.chip').find((c) => c.text().startsWith('Семья'))!.trigger('click')
    await page.findAll('.tab').find((b) => b.text().includes('Дела'))!.trigger('click')
    await page.find('[aria-label="Скрыть отмеченные"]').trigger('click')
    expect(texts(page)).toEqual(['Позвонить'])
    expect(page.text()).toContain('1 отмеченных скрыто')

    await page.find('[aria-label="Меню"]').trigger('click')
    const clearListEntry = () => page.findAll('[role=menuitem]').find((b) => b.text() === 'Очистить список')
    expect(clearListEntry()).toBeDefined()
    await clearListEntry()!.trigger('click')
    await vi.waitFor(() => expect(texts(page)).toEqual([]))
    expect(page.text()).not.toContain('отмеченных скрыто')
    expect((await db.outbox.toArray()).map((op) => op.kind === 'patch' ? [op.itemId, op.fields] : op)).toEqual([
      ['5', { deleted: true }],
      ['6', { deleted: true }],
    ])

    await page.find('[aria-label="Меню"]').trigger('click')
    expect(clearListEntry()!.attributes()).toHaveProperty('disabled')
    await page.find('.scrim').trigger('click')
    await page.find('.snackbar .action').trigger('click')
    await vi.waitFor(() => expect(texts(page)).toEqual(['Позвонить']))
    expect(await db.items.get('6')).toMatchObject({ done: true, deleted: false })
    expect((await db.items.get('7'))?.deleted).toBe(true)
  })

  test('voice jobs of the shown group appear as placeholders and vanish when n8n took them', async () => {
    await db.voiceJobs.bulkPut([
      { opId: 'v1', group: 'p', payload: { text: 'молоко' }, state: 'sending', createdAt: 1 },
      { opId: 'v2', group: 'p', payload: { text: 'хлеб' }, state: 'waiting', createdAt: 2 },
      { opId: 'v3', group: 'f', payload: { text: 'сыр' }, state: 'sending', createdAt: 3 },
    ])
    const page = await mountPage()
    await vi.waitFor(() => expect(page.findAll('.pending .chip').map((c) => c.text())).toHaveLength(2))
    expect(page.find('.pending').text()).toContain('Разбираю…')
    expect(page.find('.pending').text()).toContain('Ждёт сети…')
    await db.voiceJobs.delete('v1')
    await vi.waitFor(() => expect(page.findAll('.pending .chip')).toHaveLength(1))
    expect(page.find('.pending').text()).toContain('Ждёт сети…')
    expect(page.find('[aria-label="Голос"]').exists()).toBe(true)
  })

  test('the personal group menu has list actions and settings', async () => {
    const page = await mountPage()
    await page.find('[aria-label="Меню"]').trigger('click')
    expect(page.findAll('[role=menuitem]').map((b) => b.text())).toEqual(['Убрать отмеченные', 'Очистить список', 'Настройки'])
  })

  test('the eye hides done items and shows the count; the choice is remembered', async () => {
    const page = await mountPage()
    await page.find('[aria-label="Скрыть отмеченные"]').trigger('click')
    expect(texts(page)).toEqual(['Молоко'])
    expect(page.text()).toContain('2 отмеченных скрыто')
    expect(page.find('[aria-label="Скрыть отмеченные"]').classes()).toContain('on')
    expect(localStorage.getItem('hideDone:p:shopping')).toBe('1')
  })

  test('adding and ticking write to the local db and the outbox', async () => {
    const page = await mountPage()
    await page.find('.add-row input').setValue('Яйца')
    await page.find('.add-row').trigger('submit')
    await vi.waitFor(() => expect(texts(page)).toContain('Яйца'))
    expect((await db.outbox.toArray()).some((o) => o.kind === 'create')).toBe(true)

    ;(page.findAll('input[type=checkbox]')[0]!.element as HTMLInputElement).click()
    await vi.waitFor(async () => expect((await db.items.get('1'))!.done).toBe(true))
  })

  test('a chip badge counts other people\'s newer items; opening and leaving a group clears it', async () => {
    const page = await mountPage()
    const chip = () => page.findAll('.chip').find((c) => c.text().startsWith('Семья'))!
    expect(chip().find('.badge').text()).toBe('1')
    await chip().trigger('click')
    // the item is dated in the future, so it stays "new" — use a past one to check clearing
    await db.items.update('4', { created: '2020-01-01 00:00:00.000Z' })
    await vi.waitFor(() => expect(chip().find('.badge').exists()).toBe(false))
    expect(localStorage.getItem('lastSeen:f')).not.toBeNull()
  })

  test('the group menu offers rename and leave; leaving calls the API, syncs and returns to the personal group', async () => {
    const page = await mountPage()
    await page.findAll('.chip').find((c) => c.text().startsWith('Семья'))!.trigger('click')
    await page.find('[aria-label="Меню"]').trigger('click')
    expect(page.findAll('[role=menuitem]').map((b) => b.text())).toEqual([
      'Убрать отмеченные', 'Очистить список', 'Участники и приглашение', 'Переименовать', 'Выйти из группы', 'Настройки',
    ])
    window.confirm = vi.fn(() => true)
    await page.findAll('[role=menuitem]').find((b) => b.text() === 'Выйти из группы')!.trigger('click')
    await flushPromises()
    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/groups/f/leave', { method: 'POST' })
    expect(syncNow).toHaveBeenCalled()
    expect(useUi().currentGroup).toBe('p')
  })

  test('rename updates the group on the server and syncs, without a local write', async () => {
    const update = vi.fn(async () => ({}))
    pbMock.collection.mockReturnValueOnce({ update, create: vi.fn() })
    window.prompt = vi.fn(() => 'Дом')
    const page = await mountPage()
    await page.findAll('.chip').find((c) => c.text().startsWith('Семья'))!.trigger('click')
    await page.find('[aria-label="Меню"]').trigger('click')
    await page.findAll('[role=menuitem]').find((b) => b.text() === 'Переименовать')!.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('f', { name: 'Дом' })
    expect(syncNow).toHaveBeenCalled()
    expect((await db.groups.get('f'))!.name).toBe('Семья')
  })

  test('«＋» offers a new group (created on the server, selected after the sync) and joining by QR', async () => {
    const create = vi.fn(async () => ({ id: 'newg' }))
    pbMock.collection.mockReturnValueOnce({ update: vi.fn(), create })
    window.prompt = vi.fn(() => 'Дача')
    const page = await mountPage()

    await page.find('.chip.plus').trigger('click')
    expect(page.findAll('.scrim [role=menuitem]').map((b) => b.text())).toEqual(['Новая группа', 'Вступить по QR'])
    await page.findAll('.scrim [role=menuitem]')[0]!.trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({ name: 'Дача' })
    expect(syncNow).toHaveBeenCalled()
    expect(useUi().currentGroup).toBe('newg')
    expect(await db.groups.get('newg')).toBeUndefined()

    await page.find('.chip.plus').trigger('click')
    await page.findAll('.scrim [role=menuitem]')[1]!.trigger('click')
    expect(push).toHaveBeenCalledWith('/join')
  })
})
