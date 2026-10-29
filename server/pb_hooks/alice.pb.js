// Alice (Yandex voice assistant): pairing code, pair / resolve / ingest for the n8n skill flow.
// Handlers cannot see file-scope variables, so shared code is required inside each handler.

// The user asks for a pairing code in the app; they say it to Alice, and n8n calls /pair.
routerAdd("POST", "/api/buylist/alice/code", (e) => {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { defaultGroupId, targetGroupId } = require(`${__hooks}/lib/alice.js`)
  const { nowDate } = require(`${__hooks}/lib/events.js`)
  const userId = e.auth.id

  // 4 digits, unique among codes that are still alive (two users must never share one)
  const now = nowDate()
  let code = ""
  for (let i = 0; i < 50 && !code; i++) {
    const candidate = $security.randomStringWithAlphabet(4, "0123456789")
    const taken = $app.findRecordsByFilter("alice_links", "pairing_code = {:c} && code_expires_at > {:now} && user != {:u}", "", 1, 0, { c: candidate, now, u: userId })
    if (taken.length === 0) code = candidate
  }
  if (!code) throw httpError(503, "try_again", "Could not allocate a code, try again")

  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString().replace("T", " ")
  let link
  const existing = $app.findRecordsByFilter("alice_links", "user = {:u}", "", 1, 0, { u: userId })
  if (existing.length > 0) {
    link = existing[0]
  } else {
    link = new Record($app.findCollectionByNameOrId("alice_links"))
    link.set("user", userId)
  }
  link.set("pairing_code", code)
  link.set("code_expires_at", expiresAt)
  // keep the chosen group while the user is still a member of it; otherwise pick the default
  const target = existing.length > 0 ? targetGroupId($app, link) : defaultGroupId($app, userId)
  link.set("target_group", target)
  $app.save(link)

  return e.json(200, { code, expiresAt })
}, $apis.requireAuth())

// n8n: the user said the code to Alice. Binds the Yandex identity to the account that issued the code.
routerAdd("POST", "/api/buylist/alice/pair", (e) => {
  const { httpError, requireSecret } = require(`${__hooks}/lib/util.js`)
  const { bodyString } = require(`${__hooks}/lib/alice.js`)
  const { nowDate } = require(`${__hooks}/lib/events.js`)
  requireSecret(e)

  const body = e.requestInfo().body || {}
  const code = bodyString(body, "code")
  const yandexUserId = bodyString(body, "yandexUserId")
  const applicationId = bodyString(body, "applicationId")
  if (!code) throw httpError(400, "bad_request", "code is required")
  if (!yandexUserId && !applicationId) throw httpError(400, "bad_request", "yandexUserId or applicationId is required")

  // Decide inside the transaction, throw outside (the callback's return value would be treated as an error).
  let found = false
  $app.runInTransaction((tx) => {
    const rows = tx.findRecordsByFilter("alice_links", "pairing_code = {:c} && code_expires_at > {:now}", "", 1, 0, { c: code, now: nowDate() })
    if (rows.length === 0) return
    found = true
    const link = rows[0]

    // one Yandex identity belongs to one account: re-pairing takes it away from the previous one
    const clear = (field, value) => {
      if (!value) return
      for (const other of tx.findRecordsByFilter("alice_links", field + " = {:v} && id != {:id}", "", 0, 0, { v: value, id: link.id })) {
        other.set(field, "")
        tx.save(other)
      }
    }
    clear("yandex_user_id", yandexUserId)
    clear("application_id", applicationId)

    link.set("yandex_user_id", yandexUserId)
    link.set("application_id", applicationId)
    link.set("pairing_code", "") // single use
    link.set("code_expires_at", "")
    tx.save(link)
  })

  if (!found) throw httpError(404, "bad_code", "Unknown or expired code")
  return e.json(200, { ok: true })
})

// n8n: who is speaking and where do their items go.
routerAdd("POST", "/api/buylist/alice/resolve", (e) => {
  const { httpError, requireSecret } = require(`${__hooks}/lib/util.js`)
  const { bodyString, findLink, targetGroupId } = require(`${__hooks}/lib/alice.js`)
  requireSecret(e)

  const body = e.requestInfo().body || {}
  const link = findLink($app, bodyString(body, "yandexUserId"), bodyString(body, "applicationId"))
  if (!link) throw httpError(404, "not_paired", "Not paired")
  return e.json(200, { userId: link.getString("user"), groupId: targetGroupId($app, link) })
})

// n8n: items parsed from what the user said. Same as /api/buylist/ingest, but the user and group come from the pairing.
routerAdd("POST", "/api/buylist/alice/ingest", (e) => {
  const { httpError, requireSecret } = require(`${__hooks}/lib/util.js`)
  const { bodyString, findLink, targetGroupId } = require(`${__hooks}/lib/alice.js`)
  const { ingest, parseIngestItems } = require(`${__hooks}/lib/ingest.js`)
  requireSecret(e)

  const body = e.requestInfo().body || {}
  const opId = bodyString(body, "opId")
  if (!opId) throw httpError(400, "bad_request", "opId is required")
  const items = parseIngestItems(body.items)

  const link = findLink($app, bodyString(body, "yandexUserId"), bodyString(body, "applicationId"))
  if (!link) throw httpError(404, "not_paired", "Not paired")
  const groupId = targetGroupId($app, link)
  if (!groupId) throw httpError(404, "not_paired", "No group to write to")

  const res = ingest($app, { opId, groupId, userId: link.getString("user"), source: "alice", items })
  return e.json(200, { items: res.items })
})

// A user may change only target_group, and only to a group they belong to. Superusers (admin, tests) are unrestricted.
onRecordUpdateRequest((e) => {
  const { httpError, isMember } = require(`${__hooks}/lib/util.js`)
  const isUser = e.auth && e.auth.collection().name === "users"
  if (isUser) {
    const before = e.record.original()
    for (const field of ["user", "yandex_user_id", "application_id", "pairing_code", "code_expires_at"]) {
      if (String(e.record.get(field)) !== String(before.get(field))) {
        throw httpError(400, "forbidden_field", "Only target_group can be changed")
      }
    }
    const target = e.record.getString("target_group")
    if (target !== before.getString("target_group") && !isMember($app, target, e.auth.id)) {
      throw httpError(403, "forbidden", "Not a member of this group")
    }
  }
  e.next()
}, "alice_links")
