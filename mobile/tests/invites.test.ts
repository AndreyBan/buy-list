import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const authStore = vi.hoisted(() => ({ token: 'tok' }))
const api = vi.hoisted(() => ({ acceptInvite: vi.fn(), pb: { authStore } }))
const syncNow = vi.hoisted(() => vi.fn(async () => {}))
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
const scanner = vi.hoisted(() => ({ scan: vi.fn() }))

vi.mock('../app/lib/api', () => api)
vi.mock('../app/lib/session', () => ({ syncNow }))
vi.mock('vue-router', () => ({ useRouter: () => router }))
vi.mock('@capacitor-mlkit/barcode-scanning', () => ({ BarcodeScanner: scanner }))

import { joinByLink, parseInviteToken } from '../app/lib/invites'
import Join from '../app/pages/join.vue'
import { useUi } from '../app/stores/ui'
import { getPendingInvite } from '../app/lib/prefs'

const T = 'AbC123xyz987QwErTy456uIo'

describe('parseInviteToken', () => {
  test('accepts the app link, the public link and the proxied link', () => {
    expect(parseInviteToken(`buylist://join?token=${T}`)).toBe(T)
    expect(parseInviteToken(`https://buylist.example.com/i/${T}`)).toBe(T)
    expect(parseInviteToken(`https://example.com/pb/i/${T}`)).toBe(T)
    expect(parseInviteToken(`  http://127.0.0.1:8090/i/${T}/ \n`)).toBe(T)
  })

  test('rejects everything else', () => {
    for (const bad of ['', 'hello', `https://example.com/x/${T}`, 'buylist://join', 'buylist://join?token=', 'https://example.com/i/', `ftp://example.com/i/${T}`, 'https://example.com/i/a b']) {
      expect(parseInviteToken(bad)).toBeNull()
    }
  })
})

function gone() {
  return Object.assign(new Error('gone'), { status: 410 })
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  authStore.token = 'tok'
  api.acceptInvite.mockReset().mockResolvedValue('g1')
  syncNow.mockClear()
  router.replace.mockReset()
  scanner.scan.mockReset()
})

describe('joinByLink', () => {
  test('signed in: accepts on the server, syncs, then selects the group', async () => {
    const order: string[] = []
    api.acceptInvite.mockImplementation(async () => (order.push('accept'), 'g1'))
    syncNow.mockImplementation(async () => void order.push('sync'))
    expect(await joinByLink(`https://h/i/${T}`)).toBe('joined')
    expect(order).toEqual(['accept', 'sync'])
    expect(api.acceptInvite).toHaveBeenCalledWith(T)
    expect(useUi().currentGroup).toBe('g1')
  })

  test('signed out: keeps the token for after the login and asks for it', async () => {
    authStore.token = ''
    expect(await joinByLink(`buylist://join?token=${T}`)).toBe('login')
    expect(api.acceptInvite).not.toHaveBeenCalled()
    expect(getPendingInvite()).toBe(T)
    expect(useUi().needLogin).toBe(true)
  })

  test('410 is «invalid», other errors are «failed», garbage is «bad_link»', async () => {
    api.acceptInvite.mockRejectedValueOnce(gone())
    expect(await joinByLink(`https://h/i/${T}`)).toBe('invalid')
    api.acceptInvite.mockRejectedValueOnce(new Error('offline'))
    expect(await joinByLink(`https://h/i/${T}`)).toBe('failed')
    expect(await joinByLink('мусор')).toBe('bad_link')
    expect(useUi().currentGroup).toBeNull()
  })
})

describe('join page', () => {
  async function paste(w: ReturnType<typeof mount>, text: string) {
    await w.find('input').setValue(text)
    await w.find('form').trigger('submit')
    await flushPromises()
  }

  test('a revoked link shows «Приглашение недействительно»', async () => {
    api.acceptInvite.mockRejectedValue(gone())
    const w = mount(Join)
    await paste(w, `https://h/i/${T}`)
    expect(w.text()).toContain('Приглашение недействительно')
    expect(router.replace).not.toHaveBeenCalled()
  })

  test('a good link selects the group and goes to the main screen', async () => {
    const w = mount(Join)
    await paste(w, `https://h/i/${T}`)
    expect(useUi().currentGroup).toBe('g1')
    expect(router.replace).toHaveBeenCalledWith('/')
  })

  test('text that is not an invite link is explained', async () => {
    const w = mount(Join)
    await paste(w, 'привет')
    expect(w.text()).toContain('Это не ссылка-приглашение')
    expect(api.acceptInvite).not.toHaveBeenCalled()
  })

  test('signed out: goes to the login screen with the invite kept', async () => {
    authStore.token = ''
    const w = mount(Join)
    await paste(w, `https://h/i/${T}`)
    expect(router.replace).toHaveBeenCalledWith('/login')
    expect(getPendingInvite()).toBe(T)
  })

  test('scanning a QR with an invite link joins', async () => {
    scanner.scan.mockResolvedValue({ barcodes: [{ rawValue: `buylist://join?token=${T}` }] })
    const w = mount(Join)
    await w.find('button.scan').trigger('click')
    await flushPromises()
    expect(api.acceptInvite).toHaveBeenCalledWith(T)
    expect(router.replace).toHaveBeenCalledWith('/')
  })

  test('a scanner that cannot start leaves the paste field usable', async () => {
    scanner.scan.mockRejectedValue(new Error('not implemented'))
    const w = mount(Join)
    await w.find('button.scan').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Сканер недоступен')
    expect(w.find('input').exists()).toBe(true)
  })
})
