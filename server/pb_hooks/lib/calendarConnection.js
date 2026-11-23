function findLink(app, userId) {
  return app.findRecordsByFilter("calendar_links", "user = {:user}", "", 1, 0, { user: userId })[0]
}

function calendarLock(app, id, work) {
  const key = "calendar-lock:" + id
  const token = $security.randomString(24)
  if (app.store().getOrSet(key, () => token) !== token) return false
  try {
    return work()
  } finally {
    app.store().remove(key)
  }
}

function beginConnection(app, userId, settings) {
  const { authorizationUrl } = require(`${__hooks}/lib/googleCalendar.js`)
  const state = $security.randomString(48)
  const persist = () => {
    app.runInTransaction((tx) => {
      let link = findLink(tx, userId)
      if (!link) {
        link = new Record(tx.findCollectionByNameOrId("calendar_links"))
        link.set("user", userId)
        link.set("status", "disconnected")
      }
      link.set("oauth_state", $security.sha256(state))
      link.set("oauth_expires", Date.now() + 10 * 60_000)
      tx.save(link)
    })
    return authorizationUrl(settings, state)
  }
  const current = findLink(app, userId)
  return current ? calendarLock(app, current.id, persist) : persist()
}

function finishConnection(app, settings, google, { state, code, error }, report = () => {}) {
  const { SCOPE, ok, missing, denied } = require(`${__hooks}/lib/googleCalendar.js`)
  const { groupDate, syncMemberReminders } = require(`${__hooks}/lib/groupCalendar.js`)
  const fail = (stage, response) => {
    report(stage, response)
    return false
  }
  if (!settings) return fail("config")
  if (typeof state !== "string" || !/^[a-zA-Z0-9]{48}$/.test(state)) return fail("state_invalid")
  const hash = $security.sha256(state)
  const load = (db) => db.findRecordsByFilter("calendar_links", "oauth_state = {:hash} && oauth_expires > {:now}", "", 1, 0,
    { hash, now: Date.now() })[0]
  const candidate = load(app)
  if (!candidate) return fail("state_expired_or_used")

  let entered = false
  const result = calendarLock(app, candidate.id, () => {
    entered = true
    // Consume the state before contacting Google. The ticket prevents a slower callback
    // from overwriting a newer OAuth attempt started while these requests were in flight.
    const ticket = "used:" + hash
    let link
    app.runInTransaction((tx) => {
      link = load(tx)
      if (!link) return
      link.set("oauth_state", ticket)
      link.set("oauth_expires", 0)
      tx.save(link)
    })
    if (!link) return fail("state_expired_or_used")
    if (error) return fail("consent", { reason: error })
    if (typeof code !== "string" || !code || code.length > 2048) return fail("code_missing")

    const exchange = google.exchange(code)
    const { access_token: access, refresh_token: refresh, scope } = exchange.json
    if (!ok(exchange)) return fail("token_exchange", exchange)
    if (typeof access !== "string" || !access || typeof refresh !== "string" || !refresh) return fail("token_missing")
    if (typeof scope === "string" && !scope.split(/\s+/).includes(SCOPE)) return fail("scope_missing")

    const previous = link.getString("calendar_id")
    let calendarId = previous
    if (calendarId) {
      const existing = google.getCalendar(access, calendarId)
      if (missing(existing) || denied(existing)) calendarId = ""
      else if (!ok(existing)) return fail("calendar_lookup", existing)
    }
    if (!calendarId) {
      const created = google.createCalendar(access)
      if (!ok(created) || typeof created.json.id !== "string" || !created.json.id) return fail("calendar_create", created)
      calendarId = created.json.id
    }

    let connected = false
    app.runInTransaction((tx) => {
      const current = findLink(tx, link.getString("user"))
      if (!current || current.getString("oauth_state") !== ticket) return
      if (previous && calendarId !== previous) {
        for (const row of tx.findRecordsByFilter("calendar_reminders", "connection = {:id}", "", 0, 0, { id: current.id })) {
          if (row.getString("event_id") && groupDate(tx, row.getString("item_id"))) {
            // Remember the existing delivery so catch-up cannot copy it to a different account.
            row.set("retired", true)
            tx.save(row)
          } else {
            tx.delete(row)
          }
        }
      }
      current.set("calendar_id", calendarId)
      current.set("refresh_token", $security.encrypt(toBytes(refresh), settings.key))
      current.set("status", "connected")
      current.set("oauth_state", "")
      tx.save(current)
      syncMemberReminders(tx, current.getString("user"))
      connected = true
    })
    return connected || fail("connection_changed")
  })
  return entered ? result : fail("connection_busy")
}

function disconnect(app, userId) {
  const link = findLink(app, userId)
  if (!link) return true
  return calendarLock(app, link.id, () => {
    app.runInTransaction((tx) => {
      const current = findLink(tx, userId)
      if (!current) return
      current.set("status", "disconnected")
      current.set("refresh_token", "")
      current.set("oauth_state", "")
      current.set("oauth_expires", 0)
      tx.save(current)
    })
    return true
  })
}

module.exports = { findLink, calendarLock, beginConnection, finishConnection, disconnect }
