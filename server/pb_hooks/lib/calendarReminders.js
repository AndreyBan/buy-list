const MINUTE = 60_000
const MOSCOW_OFFSET = 3 * 60 * MINUTE

function calendarTarget(app, userId) {
  const { destination } = require(`${__hooks}/lib/deviceCalendar.js`)
  const { config } = require(`${__hooks}/lib/googleCalendar.js`)
  const { findLink } = require(`${__hooks}/lib/calendarConnection.js`)
  const device = destination(app, userId)
  if (device) return { device }
  const link = config() && findLink(app, userId)
  return link?.getString("status") === "connected" ? { connectionId: link.id } : null
}

function parseReminder(text, raw, now) {
  const { normalizeKey } = require(`${__hooks}/lib/util.js`)
  const date = raw?.date
  const time = raw?.time ?? "09:00"
  const phrase = typeof raw?.phrase === "string" ? raw.phrase.trim() : ""
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !phrase || phrase.length > 200) return null

  const local = `${date}T${time}`
  const dueAt = Date.parse(local + ":00+03:00")
  if (!Number.isFinite(dueAt) || dueAt <= now || new Date(dueAt + MOSCOW_OFFSET).toISOString().slice(0, 16) !== local) return null

  const fold = (value) => value.toLowerCase().replace(/ё/g, "е")
  const index = fold(text).indexOf(fold(phrase))
  if (index < 0) return null
  const summary = (text.slice(0, index) + " " + text.slice(index + phrase.length))
    .replace(/\s+/g, " ").replace(/^[\s,.:;–—-]+|[\s,.:;–—-]+$/g, "")
  const taskKey = normalizeKey(summary)
  return taskKey ? { dueAt, summary, taskKey } : null
}

function reminderForItem(app, connectionId, itemId) {
  return app.findRecordsByFilter("calendar_reminders", "connection = {:connection} && item_id = {:item}", "", 1, 0,
    { connection: connectionId, item: itemId })[0]
}

function scheduledItem(app, connectionId, groupId, taskKey) {
  const rows = app.findRecordsByFilter("calendar_reminders",
    "connection = {:connection} && group_id = {:group} && task_key = {:task} && retired = false", "-due_at", 0, 0,
    { connection: connectionId, group: groupId, task: taskKey })
  for (const row of rows) {
    const item = app.findRecordsByFilter("items", 'id = {:id} && list = "todo" && deleted = false', "", 1, 0, { id: row.getString("item_id") })[0]
    if (item) return { item, row }
  }
}

function saveReminder(app, connectionId, item, reminder, scheduledRow) {
  let row = reminderForItem(app, connectionId, item.id) || scheduledRow
  if (row && row.getString("item_id") === item.id && row.getInt("due_at") === reminder.dueAt &&
      row.getString("task_key") === reminder.taskKey && row.getString("summary") === reminder.summary) return
  if (!row) {
    row = new Record(app.findCollectionByNameOrId("calendar_reminders"))
    row.set("connection", connectionId)
    row.set("group_id", item.getString("group"))
  }
  if (row.getInt("event_at") && !row.getString("event_summary")) row.set("event_summary", row.getString("summary"))
  // An exact text match may already exist in a shared list. Move the author's reminder
  // to that item while retaining the Google event ID.
  row.set("item_id", item.id)
  row.set("task_key", reminder.taskKey)
  row.set("summary", reminder.summary)
  row.set("due_at", reminder.dueAt)
  row.set("next_attempt", 0)
  row.set("failures", 0)
  app.save(row)
}

function currentRow(app, id) {
  return app.findRecordsByFilter("calendar_reminders", "id = {:id}", "", 1, 0, { id })[0]
}

function clearEvent(row) {
  row.set("event_id", "")
  row.set("event_summary", "")
  row.set("event_at", 0)
  row.set("writing_at", 0)
  row.set("deleting", false)
}

function markFutureRemindersForDeletion(app, filter, params) {
  const rows = app.findRecordsByFilter("calendar_reminders", `retired = false && event_id != '' && (${filter})`, "", 0, 0, params)
  const now = Date.now()
  for (const row of rows) {
    if (Math.max(row.getInt("event_at"), row.getInt("writing_at")) <= now) continue
    row.set("deleting", true)
    row.set("next_attempt", 0)
    app.save(row)
  }
}

/** Reserve the remote ID or deletion before calling Google so a crash can retry the same operation. */
function nextOperation(app, id, user, now) {
  const { isMember } = require(`${__hooks}/lib/util.js`)
  let operation
  app.runInTransaction((tx) => {
    const row = currentRow(tx, id)
    if (!row || row.getInt("next_attempt") > now) return
    const item = tx.findRecordsByFilter("items", "id = {:id}", "", 1, 0, { id: row.getString("item_id") })[0]
    const dueAt = row.getInt("due_at")
    const eventAt = row.getInt("event_at")
    const writingAt = row.getInt("writing_at")
    const eventId = row.getString("event_id")
    const deleting = row.getBool("deleting")
    const futureEvent = Math.max(eventAt, writingAt) > now
    const active = item && !item.getBool("done") && !item.getBool("deleted") && item.getString("list") === "todo" &&
      isMember(tx, item.getString("group"), user)

    row.set("next_attempt", now + MINUTE)
    if (deleting || !active || dueAt <= now) {
      if (eventId && (deleting || futureEvent)) {
        row.set("deleting", true)
        operation = { type: "delete", eventId, dueAt }
        tx.save(row)
      } else if (!item || dueAt <= now) {
        tx.delete(row)
      } else {
        clearEvent(row)
        tx.save(row)
      }
      return
    }

    const summary = row.getString("summary")
    const eventSummary = row.getString("event_summary")
    if (eventAt !== dueAt || writingAt || (eventSummary && eventSummary !== summary)) {
      if (!futureEvent) clearEvent(row)
      const reservedId = row.getString("event_id") || $security.randomStringWithAlphabet(32, "0123456789abcdefghijklmnopqrstuv")
      row.set("event_id", reservedId)
      row.set("writing_at", Math.max(row.getInt("writing_at"), dueAt))
      operation = { type: row.getInt("event_at") ? "update" : "insert", eventId: reservedId, dueAt, summary }
    }
    tx.save(row)
  })
  return operation
}

function eventFields({ dueAt, summary }) {
  const { TIME_ZONE } = require(`${__hooks}/lib/googleCalendar.js`)
  const dateTime = (at) => ({ dateTime: new Date(at).toISOString(), timeZone: TIME_ZONE })
  return {
    summary, start: dateTime(dueAt), end: dateTime(dueAt + 15 * MINUTE),
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] },
  }
}

function applyOperation(google, access, calendarId, operation) {
  const { ok, missing, denied } = require(`${__hooks}/lib/googleCalendar.js`)
  const { eventId, type } = operation
  if (type === "delete") {
    const result = google.deleteEvent(access, calendarId, eventId)
    if (ok(result) || missing(result)) return "clear"
    return denied(result) ? "reconnect" : "retry"
  }

  const fields = eventFields(operation)
  let result = type === "insert"
    ? google.insertEvent(access, calendarId, { ...fields, id: eventId })
    : google.updateEvent(access, calendarId, eventId, fields)
  if (type === "insert" && result.status === 409) result = google.updateEvent(access, calendarId, eventId, fields)
  if (ok(result)) return "applied"
  if (denied(result)) return "reconnect"
  if (missing(result)) {
    const calendar = google.getCalendar(access, calendarId)
    if (ok(calendar)) return "clear" // deleted directly in Google; a fresh ID avoids its tombstone
    if (missing(calendar) || denied(calendar)) return "reconnect"
  }
  return "retry"
}

function finishOperation(app, id, operation, outcome, now) {
  app.runInTransaction((tx) => {
    const row = currentRow(tx, id)
    if (!row || row.getString("event_id") !== operation.eventId) return
    if (outcome === "clear") clearEvent(row)
    if (outcome === "applied") {
      row.set("event_at", operation.dueAt)
      row.set("event_summary", operation.summary)
      row.set("writing_at", 0)
    }
    if (outcome === "retry" && row.getInt("due_at") === operation.dueAt) {
      const failures = Math.min(row.getInt("failures") + 1, 5)
      row.set("next_attempt", now + Math.min(2 ** (failures - 1), 15) * MINUTE)
      row.set("failures", failures)
    } else {
      row.set("failures", 0)
    }
    tx.save(row)
  })
}

function syncReminders(app, settings, google, now) {
  const { calendarLock } = require(`${__hooks}/lib/calendarConnection.js`)
  const { ok, denied } = require(`${__hooks}/lib/googleCalendar.js`)
  const deadline = Date.now() + 45_000
  const accessTokens = new Map()
  const rows = app.findRecordsByFilter("calendar_reminders", 'connection.status = "connected" && retired = false && next_attempt <= {:now}',
    "next_attempt,id", 100, 0, { now })
  for (const row of rows) {
    if (Date.now() >= deadline) break
    const connection = row.getString("connection")
    calendarLock(app, connection, () => {
      const link = app.findRecordsByFilter("calendar_links", "id = {:id}", "", 1, 0, { id: connection })[0]
      if (!link || link.getString("status") !== "connected") return
      const operation = nextOperation(app, row.id, link.getString("user"), now)
      if (!operation) return

      const encrypted = link.getString("refresh_token")
      const calendarId = link.getString("calendar_id")
      let outcome = "reconnect"
      let refreshToken
      try {
        refreshToken = $security.decrypt(encrypted, settings.key)
      } catch (_) {
        // A replaced encryption key requires the user's consent again.
      }
      if (refreshToken) {
        if (!accessTokens.has(encrypted)) accessTokens.set(encrypted, google.refresh(refreshToken))
        const access = accessTokens.get(encrypted)
        if (ok(access) && typeof access.json.access_token === "string" && access.json.access_token) {
          outcome = applyOperation(google, access.json.access_token, calendarId, operation)
        } else if (access.reason !== "invalid_grant" && !denied(access)) {
          outcome = "retry"
        }
      }

      if (outcome === "reconnect") {
        // The lock serializes refresh with reconnect/disconnect. Read again to preserve pending OAuth state.
        app.runInTransaction((tx) => {
          const current = tx.findRecordsByFilter("calendar_links", "id = {:id}", "", 1, 0, { id: connection })[0]
          if (!current) return
          current.set("status", "reconnect_required")
          current.set("refresh_token", "")
          tx.save(current)
        })
        app.logger().warn("Google Calendar needs reconnect", "connection", connection)
      } else {
        if (outcome === "retry") app.logger().warn("Google Calendar operation will retry", "reminder", row.id, "operation", operation.type)
        finishOperation(app, row.id, operation, outcome, now)
      }
    })
  }
}

module.exports = { calendarTarget, parseReminder, scheduledItem, saveReminder, markFutureRemindersForDeletion, syncReminders }
