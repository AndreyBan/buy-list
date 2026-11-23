import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { openDb, type BuylistDB } from '../app/lib/db'

let db: BuylistDB
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }))
const endSession = vi.hoisted(() => vi.fn(async () => {}))
const links = vi.hoisted(() => ({ getFullList: vi.fn(), update: vi.fn() }))
const pbMock = vi.hoisted(() => ({ collection: vi.fn(() => links), send: vi.fn() }))

vi.mock('../app/lib/api', () => ({ pb: pbMock }))
vi.mock('../app/lib/session', () => ({ getDb: () => db, endSession }))
vi.mock('vue-router', () => ({ useRouter: () => router }))

import Settings from '../app/pages/settings.vue'
import { useUi } from '../app/stores/ui'

const PAIRED = { id: 'l1', yandex_user_id: 'y1', application_id: '', target_group: 'p' }
const UNPAIRED = { id: 'l1', yandex_user_id: '', application_id: '', target_group: 'p' }
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString().replace('T', ' ')

let w: VueWrapper | undefined

beforeEach(async () => {
  setActivePinia(createPinia())
  db = openDb(`t-${Math.random()}`)
  await db.groups.bulkPut([
    { id: 'p', name: 'ivan', is_personal: true },
    { id: 'f', name: 'Семья', is_personal: false },
  ])
  router.replace.mockReset()
  endSession.mockClear()
  links.getFullList.mockReset().mockResolvedValue([])
  links.update.mockReset().mockResolvedValue({})
  pbMock.send.mockReset().mockResolvedValue({ code: '4821', expiresAt: inMinutes(10) })
  window.confirm = vi.fn(() => true)
})

afterEach(async () => {
  vi.useRealTimers()
  w?.unmount()
  w = undefined
  await db.delete()
})

async function mountPage() {
  w = mount(Settings, { attachTo: document.body })
  await flushPromises()
  await vi.waitFor(() => expect(db.groups.count()).resolves.toBe(2))
  await flushPromises()
  return w
}

const button = (page: VueWrapper, text: string) => page.findAll('button').find((b) => b.text() === text)!

describe('Alice pairing', () => {
  test('«Подключить Алису» asks the server for a code and shows it with the phrase and a 10 minute timer', async () => {
    const page = await mountPage()
    await button(page, 'Подключить Алису').trigger('click')
    await flushPromises()

    expect(pbMock.send).toHaveBeenCalledWith('/api/buylist/alice/code', { method: 'POST' })
    expect(page.text()).toContain('4821')
    expect(page.text()).toContain('Скажи: «Алиса, запусти навык Домашние дела».')
    expect(page.text()).toContain('После запуска навыка скажи: «код 4821».')
    expect(page.text()).toMatch(/9:5\d|10:00/)
  })

  test('the timer counts down and an expired code is replaced by a hint', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const page = await mountPage()
    await button(page, 'Подключить Алису').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('10:00')

    await vi.advanceTimersByTimeAsync(61_000)
    expect(page.text()).toContain('8:59')

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(page.text()).not.toContain('Скажи:')
    expect(page.text()).toContain('Код устарел')
  })

  test('shows a message when the code cannot be fetched', async () => {
    pbMock.send.mockRejectedValue(new Error('offline'))
    const page = await mountPage()
    await button(page, 'Подключить Алису').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('Не удалось получить код')
    expect(page.text()).not.toContain('Скажи:')
  })

  test('a paired account shows «Алиса подключена» and no code button', async () => {
    links.getFullList.mockResolvedValue([PAIRED])
    const page = await mountPage()
    expect(page.text()).toContain('Алиса подключена')
    expect(page.text()).toContain('Алиса добавляет в:')
    expect(page.findAll('button').map((b) => b.text())).not.toContain('Подключить Алису')
  })

  test('an application id alone also counts as paired', async () => {
    links.getFullList.mockResolvedValue([{ ...UNPAIRED, application_id: 'app1' }])
    const page = await mountPage()
    expect(page.text()).toContain('Алиса подключена')
  })

  test('the selector lists the local groups (personal as «Личное») and preselects the current target', async () => {
    links.getFullList.mockResolvedValue([PAIRED])
    const page = await mountPage()
    const select = page.find('select')
    expect(select.findAll('option').map((o) => o.text())).toEqual(['Личное', 'Семья'])
    expect((select.element as HTMLSelectElement).value).toBe('p')
  })

  test('choosing a group updates alice_links.target_group', async () => {
    links.getFullList.mockResolvedValue([PAIRED])
    const page = await mountPage()
    const select = page.find('select')
    ;(select.element as HTMLSelectElement).value = 'f'
    await select.trigger('change')
    await flushPromises()

    expect(pbMock.collection).toHaveBeenCalledWith('alice_links')
    expect(links.update).toHaveBeenCalledWith('l1', { target_group: 'f' })
  })

  test('a failed update puts the old group back and says so', async () => {
    links.getFullList.mockResolvedValue([PAIRED])
    links.update.mockRejectedValue(new Error('offline'))
    const page = await mountPage()
    const select = page.find('select')
    ;(select.element as HTMLSelectElement).value = 'f'
    await select.trigger('change')
    await flushPromises()

    expect((select.element as HTMLSelectElement).value).toBe('p')
    expect(useUi().snackbar?.text).toContain('Не удалось сохранить')
  })

  test('pairing done in Alice is noticed while the code is on screen', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const page = await mountPage()
    await button(page, 'Подключить Алису').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('Скажи:')

    links.getFullList.mockResolvedValue([PAIRED])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(page.text()).toContain('Алиса подключена')
    expect(page.text()).not.toContain('Скажи:')
  })
})

describe('sign out', () => {
  test('with an empty queue it asks once and signs out, then shows the login', async () => {
    const page = await mountPage()
    await button(page, 'Выйти из аккаунта').trigger('click')
    await flushPromises()

    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(vi.mocked(window.confirm).mock.calls[0]![0]).not.toContain('неотправленные')
    expect(endSession).toHaveBeenCalledTimes(1)
    expect(router.replace).toHaveBeenCalledWith('/login')
  })

  test('with queued operations the confirmation warns that they will be lost', async () => {
    await db.outbox.add({ kind: 'patch', itemId: 'i1', group: 'f', fields: { done: true } })
    const page = await mountPage()
    await button(page, 'Выйти из аккаунта').trigger('click')
    await flushPromises()

    expect(vi.mocked(window.confirm).mock.calls[0]![0]).toContain('Есть неотправленные изменения, они пропадут')
    expect(endSession).toHaveBeenCalledTimes(1)
  })

  test('queued voice jobs count as unsent changes too', async () => {
    await db.voiceJobs.put({ opId: 'o1', group: 'f', payload: { text: 'молоко' } as never, state: 'waiting', createdAt: 1 })
    const page = await mountPage()
    await button(page, 'Выйти из аккаунта').trigger('click')
    await flushPromises()

    expect(vi.mocked(window.confirm).mock.calls[0]![0]).toContain('Есть неотправленные изменения, они пропадут')
  })

  test('declining the confirmation keeps the session', async () => {
    await db.outbox.add({ kind: 'patch', itemId: 'i1', group: 'f', fields: { done: true } })
    vi.mocked(window.confirm).mockReturnValue(false)
    const page = await mountPage()
    await button(page, 'Выйти из аккаунта').trigger('click')
    await flushPromises()

    expect(endSession).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })
})

describe('Google Calendar', () => {
  const root = '/api/buylist/google-calendar'
  const auth = 'https://accounts.google.com/o/oauth2/v2/auth?state=test'

  test('opens Google in another window and shows the connection on return', async () => {
    let status = 'disconnected'
    const popup = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    try {
      pbMock.send.mockImplementation(async (path) => path === `${root}/status` ? { status } : { authorizationUrl: auth })
      const page = await mountPage()
      await button(page, 'Подключить Google Календарь').trigger('click')
      await flushPromises()
      expect(pbMock.send).toHaveBeenCalledWith(`${root}/connect`, { method: 'POST' })
      expect(popup.opener).toBeNull()
      expect(popup.location.replace).toHaveBeenCalledWith(auth)
      status = 'connected'
      window.dispatchEvent(new Event('focus'))
      await flushPromises()
      expect(page.text()).toContain('Календарь Buy List подключён')
    } finally {
      open.mockRestore()
    }
  })

  test('revoked access shows reconnect and disconnect actions', async () => {
    let status = 'reconnect_required'
    pbMock.send.mockImplementation(async (path) => {
      if (path === `${root}/connection`) status = 'disconnected'
      return { status }
    })
    const page = await mountPage()
    expect(button(page, 'Подключить заново').exists()).toBe(true)
    await button(page, 'Отключить календарь').trigger('click')
    await flushPromises()
    expect(pbMock.send).toHaveBeenCalledWith(`${root}/connection`, { method: 'DELETE' })
    expect(button(page, 'Подключить Google Календарь').exists()).toBe(true)
  })
})
