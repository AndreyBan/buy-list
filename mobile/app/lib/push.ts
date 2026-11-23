import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { pb } from './api'
import type { ListName } from './prefs'

export type PushStatus = { available: boolean; permitted: boolean; enabled: boolean }
type Binding = { installationId: string; bindingId: string; userId: string; revision: number }
type Registration = Binding & { token: string }
export type PushTarget = { userId: string; groupId: string; list: ListName }

export interface NativePush {
  state(options: { userId: string }): Promise<PushStatus>
  enable(options: { userId: string }): Promise<PushStatus>
  registration(options: { userId: string; baseUrl: string }): Promise<Partial<Registration>>
  disable(options: { userId: string }): Promise<Partial<Binding>>
  reconcile(options: { userId: string }): Promise<void>
  takeTarget(): Promise<Partial<PushTarget>>
  addListener(event: 'target' | 'tokenChanged', handler: (event: Partial<PushTarget>) => void): Promise<PluginListenerHandle>
}

const unavailable = { available: false, permitted: false, enabled: false }
export const hasAndroidPush = Capacitor.getPlatform() === 'android'
const native = hasAndroidPush ? registerPlugin<NativePush>('BuylistPush') : null

type SendDevice = (
  method: 'PUT' | 'DELETE',
  body: { installationId: string; bindingId: string; revision: number; token?: string },
  auth: string,
) => Promise<unknown>

export function createPushController(
  native: NativePush | null, currentUser: () => string | null, authToken: () => string,
  send: SendDevice, baseUrl = () => '',
) {
  let generation = 0
  let lastRegistration: Registration | undefined
  let inFlight: Promise<void> | undefined
  let tail: Promise<unknown> = Promise.resolve()

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work)
    tail = next.catch(() => {})
    return next
  }

  async function state(): Promise<PushStatus> {
    const userId = currentUser()
    return native && userId ? native.state({ userId }) : unavailable
  }

  function sync(): Promise<void> {
    if (!native) return Promise.resolve()
    const userId = currentUser()
    if (!userId) return Promise.resolve()
    if (inFlight) return inFlight
    const since = generation
    inFlight = enqueue(async () => {
      if (generation !== since || currentUser() !== userId) return
      const registration = await native.registration({ userId, baseUrl: baseUrl() })
      const auth = authToken()
      if (generation !== since || currentUser() !== userId || !auth || !isRegistration(registration, userId)) return
      const { installationId, bindingId, revision, token } = registration
      if (lastRegistration?.bindingId === bindingId && lastRegistration.userId === userId && lastRegistration.revision === revision) return
      await send('PUT', { installationId, bindingId, revision, token }, auth)
      if (generation === since) lastRegistration = registration
    }).finally(() => { inFlight = undefined })
    return inFlight
  }

  async function enable(): Promise<PushStatus> {
    const userId = currentUser()
    if (!native || !userId) return unavailable
    const since = generation
    const status = await native.enable({ userId })
    if (since === generation && currentUser() === userId && status.enabled) {
      // A background sync may have already read the previous, disabled state.
      await inFlight?.catch(() => {})
      await sync()
    }
    return status
  }

  async function disable(): Promise<void> {
    if (!native) return
    const userId = currentUser()
    const auth = authToken()
    generation++
    lastRegistration = undefined
    if (!userId) {
      await native.reconcile({ userId: '' })
      return
    }
    // Disarm before waiting for any earlier HTTP requests to complete.
    const { installationId, bindingId, revision } = await native.disable({ userId })
    if (installationId && bindingId && revision && auth) {
      await enqueue(() => send('DELETE', { installationId, bindingId, revision }, auth)).catch(() => {})
    }
  }

  async function reconcile(): Promise<void> {
    if (!native) return
    await native.reconcile({ userId: currentUser() ?? '' })
  }

  return { state, sync, enable, disable, reconcile }
}

function isRegistration(registration: Partial<Registration>, userId: string): registration is Registration {
  return registration.userId === userId && !!registration.installationId && !!registration.bindingId && !!registration.revision && !!registration.token
}

export const push = createPushController(
  native,
  () => pb.authStore.record?.id ?? null,
  () => pb.authStore.token,
  (method, body, auth) => pb.send('/api/buylist/push/device', {
    method, body, headers: { Authorization: auth }, requestKey: null, signal: AbortSignal.timeout(5_000),
  }),
  () => pb.baseURL,
)

export function listenForPush(onTarget: (target: Partial<PushTarget>) => void, onTokenChanged: () => void) {
  if (!native) return () => {}
  const listeners = [native.addListener('target', onTarget), native.addListener('tokenChanged', onTokenChanged)]
    .map((listener) => listener.catch(() => undefined))
  void native.takeTarget().then(onTarget).catch(() => {})
  return () => { for (const listener of listeners) void listener.then((h) => h?.remove()).catch(() => {}) }
}

export async function openPushTarget(target: Partial<PushTarget>, deps: {
  currentUser: () => string | null
  canOpen: (group: string) => Promise<boolean>
  select: (group: string, list: ListName) => void
  openHome: () => Promise<unknown>
  unavailable: () => void
}): Promise<void> {
  const { userId, groupId, list } = target
  if (!userId || userId !== deps.currentUser() || !groupId || (list !== 'shopping' && list !== 'todo')) return
  const allowed = await deps.canOpen(groupId).catch(() => false)
  if (userId !== deps.currentUser()) return
  if (allowed) deps.select(groupId, list)
  await deps.openHome()
  if (!allowed && userId === deps.currentUser()) deps.unavailable()
}
