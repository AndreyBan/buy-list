// Groups: creation hooks, leave, member removal, member list.
// Handlers cannot see file-scope variables, so shared code is required inside each handler.

// Ownership is server-managed: whatever the client sends for owner / is_personal is overwritten.
onRecordCreateRequest((e) => {
  e.record.set("owner", e.auth.id)
  e.record.set("is_personal", false)
  e.next()
}, "groups")

// The creator becomes the first member. Personal groups (users.pb.js) add their own membership.
onRecordAfterCreateSuccess((e) => {
  if (!e.record.getBool("is_personal")) {
    const m = new Record($app.findCollectionByNameOrId("memberships"))
    m.set("group", e.record.id)
    m.set("user", e.record.getString("owner"))
    $app.save(m)
  }
  e.next()
}, "groups")

onRecordCreate((e) => {
  const { syncMemberReminders } = require(`${__hooks}/lib/groupCalendar.js`)
  const app = e.app
  try {
    app.runInTransaction((tx) => {
      e.app = tx
      e.next()
      syncMemberReminders(tx, e.record.getString("user"), e.record.getString("group"))
    })
  } finally {
    e.app = app
  }
}, "memberships")

routerAdd("POST", "/api/buylist/groups/{id}/leave", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { markFutureRemindersForDeletion } = require(`${__hooks}/lib/calendarReminders.js`)
  const groupId = e.request.pathValue("id")
  const userId = e.auth.id

  // Decide inside the transaction, throw outside (a JS exception would be wrapped by the runtime).
  // The callback's return value is treated as an error by PocketBase, so the outcome goes through `res`.
  let res
  $app.runInTransaction((tx) => {
    let group
    try {
      group = tx.findRecordById("groups", groupId)
    } catch (_) {
      res = { err: [404, "not_found", "Group not found"] }
      return
    }
    const mine = tx.findRecordsByFilter("memberships", "group = {:g} && user = {:u}", "", 1, 0, { g: groupId, u: userId })
    if (mine.length === 0) {
      res = { err: [403, "forbidden", "Not a member of this group"] }
      return
    }
    if (group.getBool("is_personal")) {
      res = { err: [403, "forbidden", "Cannot leave the personal group"] }
      return
    }

    tx.delete(mine[0])
    markFutureRemindersForDeletion(tx, "group_id = {:groupId} && connection.user = {:userId}", { groupId, userId })
    const rest = tx.findRecordsByFilter("memberships", "group = {:g}", "joined_at,@rowid", 1, 0, { g: groupId })
    if (rest.length === 0) {
      tx.delete(group) // cascades to items, invites, ...
      res = { deleted: true }
      return
    }
    if (group.getString("owner") === userId) {
      group.set("owner", rest[0].getString("user"))
      tx.save(group)
    }
    res = { deleted: false }
  })

  if (res.err) throw httpError(res.err[0], res.err[1], res.err[2])
  return e.json(200, { ok: true, deleted: res.deleted })
}, $apis.requireAuth())

routerAdd("POST", "/api/buylist/groups/{id}/members/{userId}/remove", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { markFutureRemindersForDeletion } = require(`${__hooks}/lib/calendarReminders.js`)
  const groupId = e.request.pathValue("id")
  const targetId = e.request.pathValue("userId")

  let err = null // see /leave: the callback's return value would be treated as an error
  $app.runInTransaction((tx) => {
    let group
    try {
      group = tx.findRecordById("groups", groupId)
    } catch (_) {
      err = [404, "not_found", "Group not found"]
      return
    }
    if (group.getString("owner") !== e.auth.id) {
      err = [403, "forbidden", "Only the owner can remove members"]
      return
    }
    if (targetId === e.auth.id) {
      err = [400, "bad_request", "The owner cannot be removed; leave the group instead"]
      return
    }
    const rows = tx.findRecordsByFilter("memberships", "group = {:g} && user = {:u}", "", 1, 0, { g: groupId, u: targetId })
    if (rows.length === 0) {
      err = [404, "not_found", "Not a member of this group"]
      return
    }
    tx.delete(rows[0])
    markFutureRemindersForDeletion(tx, "group_id = {:groupId} && connection.user = {:targetId}", { groupId, targetId })
  })

  if (err) throw httpError(err[0], err[1], err[2])
  return e.json(200, { ok: true })
}, $apis.requireAuth())

routerAdd("GET", "/api/buylist/groups/{id}/members", (e) => {
  const { httpError, isMember } = require(`${__hooks}/lib/util.js`)
  const groupId = e.request.pathValue("id")
  if (!isMember($app, groupId, e.auth.id)) throw httpError(403, "forbidden", "Not a member of this group")

  const ownerId = $app.findRecordById("groups", groupId).getString("owner")
  const rows = $app.findRecordsByFilter("memberships", "group = {:g}", "joined_at,@rowid", 0, 0, { g: groupId })
  const members = rows.map((m) => {
    const u = $app.findRecordById("users", m.getString("user"))
    return {
      id: u.id,
      name: u.getString("name"),
      email: u.getString("email"),
      color: u.getString("color"),
      isOwner: u.id === ownerId,
    }
  })
  return e.json(200, { members })
}, $apis.requireAuth())
