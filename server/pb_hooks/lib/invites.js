// Invite helpers shared by the routes in invites.pb.js.
// Loaded inside handlers: require(`${__hooks}/lib/invites.js`)

const TTL_MS = 7 * 86_400_000 // an invite lives 7 days
const REUSE_MIN_MS = 86_400_000 // a link invite is reused while more than a day is left

/** The group, if the user is a member and it is not their personal group; otherwise throws 404 / 403. */
function sharableGroup(app, groupId, userId) {
  const { httpError, isMember } = require(`${__hooks}/lib/util.js`)
  let group
  try {
    group = app.findRecordById("groups", groupId)
  } catch (_) {
    throw httpError(404, "not_found", "Group not found")
  }
  if (!isMember(app, groupId, userId)) throw httpError(403, "forbidden", "Not a member of this group")
  if (group.getBool("is_personal")) throw httpError(403, "forbidden", "The personal group cannot be shared")
  return group
}

/** PocketBase date format ("2030-01-01 00:00:00.000Z"), also usable as a filter parameter. */
function dbDate(ms) {
  return new Date(ms).toISOString().replace("T", " ")
}

function newToken() {
  return $security.randomStringWithAlphabet(24, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
}

/** The open (not revoked, not expired) invite with this token, or null. */
function findOpenByToken(app, token) {
  if (!token) return null
  const rows = app.findRecordsByFilter("invites", "token = {:t} && revoked = false && expires_at > {:now}", "", 1, 0, {
    t: token,
    now: dbDate(Date.now()),
  })
  return rows.length ? rows[0] : null
}

/** Open invites bound to an email address (lower case). */
function findOpenByEmail(app, email) {
  return app.findRecordsByFilter("invites", "email = {:e} && revoked = false && expires_at > {:now}", "created,@rowid", 0, 0, {
    e: email,
    now: dbDate(Date.now()),
  })
}

/** An open invite of the group (link invite when email is "") with more than a day left, or null. */
function findReusable(app, groupId, email) {
  const rows = app.findRecordsByFilter(
    "invites",
    "group = {:g} && email = {:e} && revoked = false && expires_at > {:min}",
    "-created,-@rowid",
    1,
    0,
    { g: groupId, e: email, min: dbDate(Date.now() + REUSE_MIN_MS) },
  )
  return rows.length ? rows[0] : null
}

function createInvite(app, groupId, createdBy, email) {
  const inv = new Record(app.findCollectionByNameOrId("invites"))
  inv.set("group", groupId)
  inv.set("token", newToken())
  inv.set("created_by", createdBy)
  inv.set("expires_at", dbDate(Date.now() + TTL_MS))
  inv.set("revoked", false)
  inv.set("email", email)
  app.save(inv)
  return inv
}

/** Adds the user to the group unless already a member. Safe to call concurrently. */
function addMember(app, groupId, userId) {
  const { isMember } = require(`${__hooks}/lib/util.js`)
  if (isMember(app, groupId, userId)) return
  try {
    const m = new Record(app.findCollectionByNameOrId("memberships"))
    m.set("group", groupId)
    m.set("user", userId)
    app.save(m)
  } catch (err) {
    if (!isMember(app, groupId, userId)) throw err // lost a race against the unique index -> already a member
  }
}

module.exports = { sharableGroup, dbDate, findOpenByToken, findOpenByEmail, findReusable, createInvite, addMember }
