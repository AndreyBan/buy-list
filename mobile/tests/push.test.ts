import { beforeEach, expect, test, vi } from 'vitest'
import { createPushController, openPushTarget, type NativePush } from '../app/lib/push'

const binding = { installationId: 'installation', bindingId: 'binding', userId: 'user-a', revision: 1 }
const target = { userId: 'user-a', groupId: 'group', list: 'todo' as const }
const status = { available: true, permitted: true, enabled: true }

let user: string | null
let auth: string
let native: NativePush
let send: ReturnType<typeof vi.fn>

beforeEach(() => {
  user = 'user-a'
  auth = 'token-a'
  native = {
    state: vi.fn(async () => status),
    enable: vi.fn(async () => status),
    registration: vi.fn(async () => ({ ...binding, token: 'push-token' })),
    disable: vi.fn(async () => binding),
    reconcile: vi.fn(async () => {}),
    takeTarget: vi.fn(async () => ({})),
    addListener: vi.fn(),
  }
  send = vi.fn(async () => {})
})

const controller = () => createPushController(native, () => user, () => auth, send)

test('denied Android permission keeps push disabled and does not register a device', async () => {
  vi.mocked(native.enable).mockResolvedValue({ available: true, permitted: false, enabled: false })
  expect(await controller().enable()).toEqual({ available: true, permitted: false, enabled: false })
  expect(native.enable).toHaveBeenCalledWith({ userId: 'user-a' })
  expect(send).not.toHaveBeenCalled()
})

test('registers a device once and updates a rotated token using the same binding', async () => {
  const push = controller()
  await push.enable()
  await push.sync()
  expect(send).toHaveBeenCalledTimes(1)
  vi.mocked(native.registration).mockResolvedValue({ ...binding, revision: 2, token: 'rotated' })
  await push.sync()
  expect(send).toHaveBeenLastCalledWith('PUT', { installationId: 'installation', bindingId: 'binding', revision: 2, token: 'rotated' }, 'token-a')
})

test('an offline sign-out disables delivery locally even if the server cannot revoke it', async () => {
  const push = controller()
  send.mockRejectedValueOnce(new Error('offline'))
  vi.mocked(native.disable).mockResolvedValue({ ...binding, revision: 2 })
  await push.disable()
  expect(native.disable).toHaveBeenCalledWith({ userId: 'user-a' })
  expect(send).toHaveBeenCalledWith('DELETE', { installationId: 'installation', bindingId: 'binding', revision: 2 }, 'token-a')
  expect(vi.mocked(native.disable).mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
})

test('switching accounts while fetching a token discards the old registration', async () => {
  vi.mocked(native.registration).mockImplementationOnce(async () => {
    user = 'user-b'
    auth = 'token-b'
    return { ...binding, token: 'push-token' }
  })
  await controller().sync()
  expect(send).not.toHaveBeenCalled()
})

test('a tap selects the right group and list when access is verified, and falls back when revoked', async () => {
  const canOpen = vi.fn(async () => true)
  const openHome = vi.fn(async () => {})
  const select = vi.fn()
  const unavailable = vi.fn()
  const deps = { currentUser: () => user, canOpen, openHome, select, unavailable }
  await openPushTarget(target, deps)
  expect(select).toHaveBeenCalledWith('group', 'todo')
  expect(openHome).toHaveBeenCalledTimes(1)
  canOpen.mockResolvedValueOnce(false)
  await openPushTarget(target, deps)
  expect(openHome).toHaveBeenCalledTimes(2)
  expect(unavailable).toHaveBeenCalledTimes(1)
  user = 'user-b'
  await openPushTarget(target, deps)
  expect(canOpen).toHaveBeenCalledTimes(2)
  expect(select).toHaveBeenCalledTimes(1)
})
