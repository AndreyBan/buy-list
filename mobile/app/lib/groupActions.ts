// Group actions shared by the main screen and the group screen. Each one goes to the server first and then pulls
// (syncNow); the local database is never written here. Failures are reported in the snackbar.
import { pb } from './api'
import { removeMember } from './invites'
import { syncNow } from './session'
import { useUi } from '../stores/ui'

export type GroupRef = { id: string; name: string }

const offline = (what: string) => `Не удалось ${what}. Нужна связь.`

/** Asks for a name and creates the group; returns its id (selected once the sync has brought it in) or null. */
export async function createGroup(): Promise<string | null> {
  const name = window.prompt('Название новой группы')?.trim()
  if (!name) return null
  const ui = useUi()
  try {
    const rec = await pb.collection('groups').create({ name })
    await syncNow()
    ui.currentGroup = rec.id
    return rec.id
  } catch {
    ui.snackbar = { text: offline('создать группу') }
    return null
  }
}

export async function renameGroup(g: GroupRef): Promise<boolean> {
  const name = window.prompt('Название группы', g.name)?.trim()
  if (!name || name === g.name) return false
  try {
    await pb.collection('groups').update(g.id, { name })
    await syncNow()
    return true
  } catch {
    useUi().snackbar = { text: offline('переименовать') }
    return false
  }
}

/** After a successful exit the personal group is shown. */
export async function leaveGroup(g: GroupRef, personalId: string | null): Promise<boolean> {
  if (!window.confirm(`Выйти из группы «${g.name}»?`)) return false
  const ui = useUi()
  try {
    await pb.send(`/api/buylist/groups/${g.id}/leave`, { method: 'POST' })
  } catch {
    ui.snackbar = { text: offline('выйти из группы') }
    return false
  }
  ui.currentGroup = personalId
  await syncNow()
  return true
}

/** Owner only (the server enforces it). */
export async function deleteGroup(g: GroupRef, personalId: string | null): Promise<boolean> {
  if (!window.confirm(`Удалить группу «${g.name}» вместе со всеми пунктами? Это нельзя отменить.`)) return false
  const ui = useUi()
  try {
    await pb.collection('groups').delete(g.id)
  } catch {
    ui.snackbar = { text: offline('удалить группу') }
    return false
  }
  ui.currentGroup = personalId
  await syncNow()
  return true
}

/** Owner only (the server enforces it). */
export async function kickMember(g: GroupRef, userId: string, memberName: string): Promise<boolean> {
  if (!window.confirm(`Исключить ${memberName} из группы «${g.name}»?`)) return false
  try {
    await removeMember(g.id, userId)
    await syncNow()
    return true
  } catch {
    useUi().snackbar = { text: offline('исключить участника') }
    return false
  }
}
