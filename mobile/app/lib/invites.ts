import { acceptInvite, pb } from './api'
import { setPendingInvite } from './prefs'
import { syncNow } from './session'
import { useUi } from '../stores/ui'

const TOKEN = '[A-Za-z0-9]+'
const PUBLIC_PATH = new RegExp(`(?:^|/)i/(${TOKEN})/?$`)

/** The invite token in `buylist://join?token=T`, `https://<host>/i/T` or `…/pb/i/T`; null for anything else. */
export function parseInviteToken(input: string): string | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (url.protocol === 'buylist:') {
    const t = url.hostname === 'join' ? url.searchParams.get('token') : null
    return t && new RegExp(`^${TOKEN}$`).test(t) ? t : null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return PUBLIC_PATH.exec(url.pathname)?.[1] ?? null
}

export type JoinOutcome = 'joined' | 'login' | 'invalid' | 'failed' | 'bad_link'

/**
 * Joins the group an invite link points to. The server does the joining; the group reaches the local database through
 * the sync, and is selected only after that. Signed out, the token is kept for after the login.
 */
export async function joinByLink(link: string): Promise<JoinOutcome> {
  const token = parseInviteToken(link)
  if (!token) return 'bad_link'
  const ui = useUi()
  if (!pb.authStore.token || ui.needLogin) {
    setPendingInvite(token)
    ui.needLogin = true
    return 'login'
  }
  let groupId: string
  try {
    groupId = await acceptInvite(token)
  } catch (e) {
    return (e as { status?: number }).status === 410 ? 'invalid' : 'failed'
  }
  await syncNow().catch(() => {}) // the group arrives with the next successful sync anyway
  ui.currentGroup = groupId
  return 'joined'
}

export const joinMessage: Record<Exclude<JoinOutcome, 'joined' | 'login'>, string> = {
  invalid: 'Приглашение недействительно',
  failed: 'Не удалось вступить. Нужна связь.',
  bad_link: 'Это не ссылка-приглашение',
}

// --- group screen calls (all go to the server; the local copy follows through the sync) -------------------

export type Member = { id: string; name: string; email: string; color: string; isOwner: boolean }
export type InviteLink = { token: string; url: string; expiresAt: string }

export async function fetchMembers(groupId: string): Promise<Member[]> {
  const res = await pb.send(`/api/buylist/groups/${groupId}/members`, { method: 'GET' })
  return res.members
}

/** The group's shareable link (the server reuses a live one). */
export function fetchInviteLink(groupId: string): Promise<InviteLink> {
  return pb.send(`/api/buylist/groups/${groupId}/invites`, { method: 'POST' })
}

export async function sendEmailInvite(groupId: string, email: string): Promise<void> {
  await pb.send(`/api/buylist/groups/${groupId}/invites/email`, { method: 'POST', body: { email } })
}

export async function revokeInvite(token: string): Promise<void> {
  await pb.send(`/api/buylist/invites/${encodeURIComponent(token)}/revoke`, { method: 'POST' })
}

export async function removeMember(groupId: string, userId: string): Promise<void> {
  await pb.send(`/api/buylist/groups/${groupId}/members/${userId}/remove`, { method: 'POST' })
}
