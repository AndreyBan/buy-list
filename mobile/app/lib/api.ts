import PocketBase, { AsyncAuthStore, ClientResponseError } from 'pocketbase'
import { Preferences } from '@capacitor/preferences'
import { useRuntimeConfig } from '#imports'
import { withRequestTimeout } from './transport'

const AUTH_KEY = 'pb_auth'

const stored = Preferences.get({ key: AUTH_KEY }).then((r) => r.value ?? '')

const authStore = new AsyncAuthStore({
  save: (serialized) => Preferences.set({ key: AUTH_KEY, value: serialized }),
  clear: () => Preferences.remove({ key: AUTH_KEY }),
  initial: stored,
})

let instance: PocketBase | undefined

function create(): PocketBase {
  const client = new PocketBase(useRuntimeConfig().public.pbUrl, authStore)
  client.autoCancellation(false) // several sync jobs legitimately run the same request type
  return withRequestTimeout(client)
}

/** The client is created on first use, inside the Nuxt context (runtime config is not readable at import time). */
export const pb: PocketBase = new Proxy({} as PocketBase, {
  get(_t, prop) {
    instance ??= create()
    const v = Reflect.get(instance, prop)
    return typeof v === 'function' ? v.bind(instance) : v
  },
  set(_t, prop, value) {
    instance ??= create()
    return Reflect.set(instance, prop, value)
  },
})

/** Resolves once the stored token has been read from Preferences. */
export async function authReady(): Promise<void> {
  await stored.catch(() => {})
  await new Promise((r) => setTimeout(r, 0)) // let the store's own continuation copy the token in
}

export function me(): string | null {
  return pb.authStore.record?.id ?? null
}

/** Opens registration for an invited email. 'invite_required' when neither a valid link nor an email invite exists. */
export async function startLogin(email: string, inviteToken?: string): Promise<'ok' | 'invite_required'> {
  try {
    await pb.send('/api/buylist/auth/start', { method: 'POST', body: { email, inviteToken: inviteToken ?? '' } })
    return 'ok'
  } catch (e) {
    if (e instanceof ClientResponseError && e.status === 403 && e.response?.data?.code?.code === 'invite_required') {
      return 'invite_required'
    }
    throw e
  }
}

export async function requestCode(email: string): Promise<string> {
  return (await pb.collection('users').requestOTP(email)).otpId
}

export async function confirmCode(otpId: string, code: string): Promise<void> {
  await pb.collection('users').authWithOTP(otpId, code)
}

export async function acceptInvite(token: string): Promise<string> {
  const res = await pb.send(`/api/buylist/invites/${encodeURIComponent(token)}/accept`, { method: 'POST' })
  return res.groupId
}

export async function claimEmailInvites(): Promise<void> {
  await pb.send('/api/buylist/invites/claim-email', { method: 'POST' })
}
