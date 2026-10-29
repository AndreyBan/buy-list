// Per-device UI preferences kept in localStorage. Every access is wrapped: storage can be blocked or full.

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* preference is lost, the app keeps working */
  }
}

export type ListName = 'shopping' | 'todo'

export function getHideDone(group: string, list: ListName): boolean {
  return read(`hideDone:${group}:${list}`) === '1'
}

export function setHideDone(group: string, list: ListName, hide: boolean): void {
  write(`hideDone:${group}:${list}`, hide ? '1' : null)
}

/** ISO time of the last time the group's list was shown (for the "new since last visit" mark). */
export function getLastSeen(group: string): string | null {
  return read(`lastSeen:${group}`)
}

export function setLastSeen(group: string, iso: string): void {
  write(`lastSeen:${group}`, iso)
}

/** Invite token from a link opened before the user was signed in; accepted right after login. */
export function getPendingInvite(): string | null {
  return read('pendingInvite')
}

export function setPendingInvite(token: string | null): void {
  write('pendingInvite', token)
}

/** Forgets everything stored per user on this device (hide-done flags, last visits, a waiting invite): used on sign-out. */
export function clearUserPrefs(): void {
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)!)
    for (const k of keys) if (k.startsWith('hideDone:') || k.startsWith('lastSeen:') || k === 'pendingInvite') localStorage.removeItem(k)
  } catch {
    /* storage blocked: nothing was stored either */
  }
}
