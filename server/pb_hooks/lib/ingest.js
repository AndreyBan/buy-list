// Writes items arriving from voice / Alice with duplicate matching. Idempotent per opId.

/**
 * @param app     the app (or a transaction app)
 * @param params  {opId, groupId, userId, source, items: [{text, qty?, list, category?, reminder?}]}
 * @returns       {items: Record[]} the affected records, in input order
 */
function ingest(app, params) {
  const { CATEGORIES, normalizeKey, isMember, httpError } = require(`${__hooks}/lib/util.js`)
  const { calendarTarget, scheduledItem, saveReminder } = require(`${__hooks}/lib/calendarReminders.js`)
  const { findScheduledDeviceItem, saveDeviceReminder } = require(`${__hooks}/lib/deviceCalendar.js`)
  const { sharedGroup, scheduledGroupItem, saveGroupReminder } = require(`${__hooks}/lib/groupCalendar.js`)
  const { opId, groupId, userId, source } = params

  const done = findOp(app, opId)
  if (done) return { items: recordsByIds(app, done) }

  const affected = []
  const actorKeys = []
  try {
    app.runInTransaction((tx) => {
      if (!isMember(tx, groupId, userId)) throw httpError(403, "forbidden", "Not a member of this group")
      const wantsReminder = (source === "voice" || source === "alice") && params.items.some((item) => item.reminder)
      const shared = wantsReminder && sharedGroup(tx, groupId)
      const { device, connectionId } = wantsReminder ? (calendarTarget(tx, userId) || {}) : {}
      const scheduleFor = device
        ? (reminder) => findScheduledDeviceItem(tx, userId, device.deviceId, groupId, reminder.taskKey, Date.now())
        : (reminder) => scheduledItem(tx, connectionId, groupId, reminder.taskKey)
      const saveScheduled = (item, reminder, previous) => {
        if (shared) saveGroupReminder(tx, item, reminder, userId, previous)
        else if (device) saveDeviceReminder(tx, userId, device, item, reminder, previous)
        else saveReminder(tx, connectionId, item, reminder, previous)
      }
      // live items of the group per list, with their comparison keys (grows as we create)
      const known = { shopping: null, todo: null }
      const load = (list) => {
        if (!known[list]) {
          const rows = tx.findRecordsByFilter("items", "group = {:g} && list = {:l} && deleted = false", "created,@rowid", 0, 0, { g: groupId, l: list })
          const byKey = Object.create(null)
          for (const r of rows) {
            const k = normalizeKey(r.getString("text"))
            if (k && !byKey[k]) byKey[k] = r
          }
          known[list] = byKey
        }
        return known[list]
      }

      for (const input of params.items) {
        const text = String(input.text).trim()
        const qty = input.qty == null ? "" : String(input.qty).trim()
        const key = normalizeKey(text)
        const byKey = load(input.list)
        const reminder = wantsReminder && (shared || connectionId || device) ? input.reminder : null
        const scheduled = reminder && shared ? scheduledGroupItem(tx, groupId, reminder.taskKey, Date.now()) : null
        const previous = reminder && !scheduled && (connectionId || device) ? scheduleFor(reminder) : null
        const scheduledTask = scheduled || previous?.item
        const existing = (key ? byKey[key] : null) || scheduledTask

        if (existing) {
          let changed = false
          if (existing.getBool("done")) {
            existing.set("done", false)
            changed = true
          }
          if (qty && qty !== existing.getString("qty")) {
            existing.set("qty", qty)
            changed = true
          }
          const previousKey = normalizeKey(existing.getString("text"))
          if (scheduledTask?.id === existing.id && previousKey !== key) {
            if (byKey[previousKey]?.id === existing.id) delete byKey[previousKey]
            existing.set("text", text)
            byKey[key] = existing
            changed = true
          }
          if (changed) {
            // the model hook (items.pb.js) reads the actor from the store; hooks of a transaction
            // run after commit, so the keys are removed only once the transaction is over
            app.store().set("item-actor:" + existing.id, userId)
            actorKeys.push("item-actor:" + existing.id)
            tx.save(existing)
          }
          if (reminder) saveScheduled(existing, reminder, previous?.row)
          affected.push(existing)
          continue
        }

        let category = ""
        if (input.list === "shopping") {
          const given = input.category == null ? "" : String(input.category).trim()
          if (given) category = CATEGORIES.indexOf(given) >= 0 ? given : "Другое"
        }
        const item = new Record(tx.findCollectionByNameOrId("items"))
        item.set("group", groupId)
        item.set("list", input.list)
        item.set("text", text)
        item.set("qty", qty)
        item.set("category", category)
        item.set("done", false)
        item.set("deleted", false)
        item.set("created_by", userId)
        item.set("source", source)
        tx.save(item)
        if (reminder) saveScheduled(item, reminder)
        if (key) byKey[key] = item
        affected.push(item)
      }

      // the unique index on op_id makes a concurrent duplicate fail here and roll everything back
      const op = new Record(tx.findCollectionByNameOrId("ingest_ops"))
      op.set("op_id", opId)
      op.set("result", { ids: affected.map((r) => r.id) })
      tx.save(op)
    })
  } catch (err) {
    // lost a race with the same opId? then the winner's result is the answer
    const winner = findOp(app, opId)
    if (!winner) throw err
    return { items: recordsByIds(app, winner) }
  } finally {
    for (const k of actorKeys) app.store().remove(k)
  }
  return { items: affected.map((r) => app.findRecordById("items", r.id)) }
}

/**
 * Validates the `items` array of an ingest request body and normalizes it.
 * Throws a 400 httpError on bad input.
 */
function parseIngestItems(rawItems) {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { parseReminder } = require(`${__hooks}/lib/calendarReminders.js`)
  if (!Array.isArray(rawItems)) throw httpError(400, "bad_request", "items must be an array")
  const items = []
  for (const raw of rawItems) {
    const text = raw && typeof raw.text === "string" ? raw.text.trim() : ""
    if (!text) throw httpError(400, "bad_request", "Every item needs a non-empty text")
    if (raw.list !== "shopping" && raw.list !== "todo") throw httpError(400, "bad_request", "list must be shopping or todo")
    items.push({
      text,
      qty: typeof raw.qty === "string" ? raw.qty : raw.qty == null ? "" : String(raw.qty),
      list: raw.list,
      category: typeof raw.category === "string" ? raw.category : "",
      reminder: raw.list === "todo" && raw.reminder ? parseReminder(text, raw.reminder, Date.now()) : null,
    })
  }
  return items
}

function findOp(app, opId) {
  const rows = app.findRecordsByFilter("ingest_ops", "op_id = {:o}", "", 1, 0, { o: opId })
  if (rows.length === 0) return null
  return JSON.parse(rows[0].getString("result")).ids || []
}

function recordsByIds(app, ids) {
  const out = []
  for (const id of ids) {
    try {
      out.push(app.findRecordById("items", id))
    } catch (_) {
      // gone (group deleted): skip
    }
  }
  return out
}

module.exports = { ingest, parseIngestItems }
