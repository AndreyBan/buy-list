import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { openDb, type BuylistDB } from '../app/lib/db'

let db: BuylistDB
const syncNow = vi.hoisted(() => vi.fn(async () => {}))
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }))
const share = vi.hoisted(() => vi.fn(async () => ({})))
const groupsApi = vi.hoisted(() => ({ update: vi.fn(async () => ({})), delete: vi.fn(async () => true), create: vi.fn() }))
const pbMock = vi.hoisted(() => ({
  collection: vi.fn(() => groupsApi),
  send: vi.fn(),
}))

const members = [
  { id: 'u1', name: 'Иван', email: 'i@x.ru', color: '#f00', isOwner: true },
  { id: 'u2', name: 'Маша', email: 'm@x.ru', color: '#0f0', isOwner: false },
]
let me = 'u1'

vi.mock('../app/lib/api', () => ({ me: () => me, pb: pbMock }))
vi.mock('../app/lib/session', () => ({ getDb: () => db, syncNow }))
vi.mock('vue-router', () => ({ useRouter: () => router, useRoute: () => ({ params: { id: 'f' } }) }))
vi.mock('@capacitor/share', () => ({ Share: { share } }))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (t: string) => `data:image/png;base64,QR-${t}`) } }))

import Group from '../app/pages/groups/[id].vue'
import { useUi } from '../app/stores/ui'

const LINK = { token: 'TOK', url: 'https://h/i/TOK', expiresAt: '2030-01-01 00:00:00.000Z' }

function routeSend(path: string) {
  if (path.endsWith('/members')) return Promise.resolve({ members })
  if (path.endsWith('/invites')) return Promise.resolve(LINK)
  return Promise.resolve({ ok: true })
}

let w: VueWrapper | undefined

beforeEach(async () => {
  setActivePinia(createPinia())
  me = 'u1'
  db = openDb(`t-${Math.random()}`)
  await db.groups.bulkPut([
    { id: 'p', name: 'ivan', is_personal: true },
    { id: 'f', name: 'Семья', is_personal: false },
  ])
  syncNow.mockClear()
  router.replace.mockReset()
  share.mockClear()
  pbMock.send.mockReset().mockImplementation(routeSend)
  groupsApi.update.mockClear()
  groupsApi.delete.mockClear()
  window.confirm = vi.fn(() => true)
})

afterEach(async () => {
  w?.unmount()
  w = undefined
  await db.delete()
})

async function mountPage() {
  w = mount(Group, { attachTo: document.body })
  await vi.waitFor(() => expect(w!.text()).toContain('Маша'))
  return w
}

const button = (page: VueWrapper, text: string) => page.findAll('button').find((b) => b.text() === text)!

describe('group screen', () => {
  test('lists the members; the owner sees «Исключить» only next to the others', async () => {
    const page = await mountPage()
    expect(page.findAll('.member .who').map((m) => m.text())).toEqual(['Иван (вы)владелец', 'Маша'])
    expect(page.findAll('.member button').map((b) => b.text())).toEqual(['Исключить'])
    expect(button(page, 'Удалить группу').exists()).toBe(true)
  })

  test('a plain member has no «Исключить» and no «Удалить группу»', async () => {
    me = 'u2'
    const page = await mountPage()
    expect(page.findAll('button').filter((b) => b.text() === 'Исключить')).toHaveLength(0)
    expect(page.findAll('button').filter((b) => b.text() === 'Удалить группу')).toHaveLength(0)
  })

  test('«Исключить» asks, calls the server, reloads the members and syncs', async () => {
    const page = await mountPage()
    await button(page, 'Исключить').trigger('click')
    await flushPromises()
    expect(window.confirm).toHaveBeenCalled()
    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/groups/f/members/u2/remove', { method: 'POST' })
    expect(syncNow).toHaveBeenCalled()
  })

  test('«Выйти из группы» confirms, leaves on the server, shows the personal group and goes home', async () => {
    const page = await mountPage()
    await button(page, 'Выйти из группы').trigger('click')
    await flushPromises()
    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/groups/f/leave', { method: 'POST' })
    expect(useUi().currentGroup).toBe('p')
    expect(router.replace).toHaveBeenCalledWith('/')
  })

  test('declining the confirmation does nothing', async () => {
    window.confirm = vi.fn(() => false)
    const page = await mountPage()
    await button(page, 'Выйти из группы').trigger('click')
    await button(page, 'Удалить группу').trigger('click')
    await flushPromises()
    expect(pbMock.send).not.toHaveBeenCalledWith(expect.stringContaining('/leave'), expect.anything())
    expect(groupsApi.delete).not.toHaveBeenCalled()
  })

  test('«Удалить группу» deletes the record on the server, then syncs and goes home', async () => {
    const page = await mountPage()
    await button(page, 'Удалить группу').trigger('click')
    await flushPromises()
    expect(groupsApi.delete).toHaveBeenCalledWith('f')
    expect(syncNow).toHaveBeenCalled()
    expect(router.replace).toHaveBeenCalledWith('/')
    expect((await db.groups.get('f'))!.name).toBe('Семья') // no local write; the sync removes it
  })

  test('«Переименовать» updates on the server and syncs', async () => {
    window.prompt = vi.fn(() => 'Дом')
    const page = await mountPage()
    await button(page, 'Переименовать').trigger('click')
    await flushPromises()
    expect(groupsApi.update).toHaveBeenCalledWith('f', { name: 'Дом' })
    expect(syncNow).toHaveBeenCalled()
  })

  test('leaves the screen when the group disappears locally', async () => {
    await mountPage()
    await db.groups.delete('f')
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })
})

describe('invite sheet', () => {
  async function openSheet(page: VueWrapper) {
    await button(page, 'Пригласить').trigger('click')
    await vi.waitFor(() => expect(page.find('img.qr').exists()).toBe(true))
  }

  test('shows the QR of the link and shares the link with the group name', async () => {
    const page = await mountPage()
    await openSheet(page)
    expect(page.find('img.qr').attributes('src')).toContain(`QR-${LINK.url}`)
    await page.find('button.share').trigger('click')
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: LINK.url, text: 'Присоединяйся к списку «Семья»' }))
  })

  test('sends an email invite', async () => {
    const page = await mountPage()
    await openSheet(page)
    await page.find('input[type=email]').setValue('new@x.ru')
    await page.find('.sheet form').trigger('submit')
    await flushPromises()
    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/groups/f/invites/email', { method: 'POST', body: { email: 'new@x.ru' } })
    expect(page.text()).toContain('Приглашение отправлено на new@x.ru')
  })

  test('the owner can revoke the link; a plain member cannot', async () => {
    const page = await mountPage()
    await openSheet(page)
    await button(page, 'Отозвать ссылку').trigger('click')
    await flushPromises()
    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/invites/TOK/revoke', { method: 'POST' })
    expect(page.find('img.qr').exists()).toBe(false)

    w!.unmount()
    me = 'u2'
    const other = await mountPage()
    await openSheet(other)
    expect(other.findAll('button').filter((b) => b.text() === 'Отозвать ссылку')).toHaveLength(0)
  })
})
