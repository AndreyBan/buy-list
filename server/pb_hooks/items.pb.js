// Items: request-level ownership fields, history (item_events), categorization.
// Handlers cannot see file-scope variables, so shared code is required inside each handler.

// Client create: created_by is always the caller (superusers keep whatever they send).
onRecordCreateRequest((e) => {
  if (!e.auth || e.auth.collection().name !== "users") return e.next()
  const user = e.auth.id
  e.record.set("created_by", user)
  const source = e.record.getString("source")
  if (e.record.getString("list") !== "todo" || (source && source !== "text") || e.record.getBool("deleted") || e.record.getBool("done")) {
    return e.next()
  }

  const { typedReminder } = require(`${__hooks}/lib/typedReminder.js`)
  const { calendarTarget, saveReminder } = require(`${__hooks}/lib/calendarReminders.js`)
  const { saveDeviceReminder } = require(`${__hooks}/lib/deviceCalendar.js`)
  const { sharedGroup, saveGroupReminder } = require(`${__hooks}/lib/groupCalendar.js`)
  // PocketBase normalizes the request's autodate fields before this hook. Read the original timestamp only for relative reminders.
  const body = new DynamicModel({ created: "" })
  try { e.bindBody(body) } catch (_) { /* draft timestamp is optional */ }
  const reminder = typedReminder(e.record.getString("text"), body.created, Date.now())
  if (!reminder) return e.next()

  const app = e.app
  try {
    app.runInTransaction((tx) => {
      e.app = tx
      e.next()
      if (sharedGroup(tx, e.record.getString("group"))) {
        saveGroupReminder(tx, e.record, reminder)
        return
      }
      const target = calendarTarget(tx, user)
      if (target?.device) saveDeviceReminder(tx, user, target.device, e.record, reminder)
      else if (target) saveReminder(tx, target.connectionId, e.record, reminder)
    })
  } finally {
    e.app = app
  }
}, "items")

// Client update: when done flips to true, done_by / done_at are the caller and now.
// The caller is also published for the model hook, which records who undid / deleted the item.
onRecordUpdateRequest((e) => {
  const { nowDate } = require(`${__hooks}/lib/events.js`)
  const { editGroupReminder, sharedGroup } = require(`${__hooks}/lib/groupCalendar.js`)
  const { markFutureRemindersForDeletion } = require(`${__hooks}/lib/calendarReminders.js`)
  const key = "item-actor:" + e.record.id // read by the model hook below
  const isUser = e.auth && e.auth.collection().name === "users"
  const before = e.record.original()
  const completed = !before.getBool("done") && e.record.getBool("done")
  const deleted = !before.getBool("deleted") && e.record.getBool("deleted")
  const previousText = before.getString("text")
  const edited = e.record.getString("text") !== previousText
  if (isUser && completed) {
    e.record.set("done_by", e.auth.id)
    e.record.set("done_at", nowDate())
  }
  if (isUser) $app.store().set(key, e.auth.id)
  const app = e.app
  try {
    if (!isUser || e.record.getString("list") !== "todo" || !(edited || completed || deleted) ||
        !sharedGroup(app, e.record.getString("group"))) return e.next()
    app.runInTransaction((tx) => {
      e.app = tx
      e.next()
      if (edited) editGroupReminder(tx, e.record, previousText, Date.now())
      if (completed || deleted) markFutureRemindersForDeletion(tx, "item_id = {:item}", { item: e.record.id })
    })
  } finally {
    e.app = app
    $app.store().remove(key)
  }
}, "items")

// Model hooks: also fire for $app.save() in server code (ingest, Alice).
onRecordAfterCreateSuccess((e) => {
  const { needsCategory, requestCategory } = require(`${__hooks}/lib/categorize.js`)
  const { writeEvent, nowDate } = require(`${__hooks}/lib/events.js`)
  const item = e.record
  writeEvent(e.app, item, "created", item.getString("created_by"), nowDate())
  if (needsCategory(item)) requestCategory(item)
  e.next()
}, "items")

onRecordAfterUpdateSuccess((e) => {
  const { writeEvent, nowDate } = require(`${__hooks}/lib/events.js`)
  const item = e.record
  const prev = item.original()
  const actor = $app.store().get("item-actor:" + item.id) || ""
  const at = nowDate()

  if (!prev.getBool("done") && item.getBool("done")) {
    writeEvent(e.app, item, "done", item.getString("done_by") || actor, item.getString("done_at") || at)
  } else if (prev.getBool("done") && !item.getBool("done")) {
    writeEvent(e.app, item, "undone", actor, at)
  }
  if (!prev.getBool("deleted") && item.getBool("deleted")) {
    writeEvent(e.app, item, "deleted", actor, at)
  }
  e.next()
}, "items")

// n8n reports the category it picked. Unknown names fall back to "Другое".
routerAdd("POST", "/api/buylist/items/{id}/category", (e) => {
  const { CATEGORIES, requireSecret, httpError } = require(`${__hooks}/lib/util.js`)
  requireSecret(e)
  let item
  try {
    item = $app.findRecordById("items", e.request.pathValue("id"))
  } catch (_) {
    throw httpError(404, "not_found", "Item not found")
  }
  const body = new DynamicModel({ category: "" })
  e.bindBody(body)
  const category = String(body.category || "").trim()
  item.set("category", CATEGORIES.indexOf(category) >= 0 ? category : "Другое")
  $app.save(item)
  return e.json(200, { ok: true })
})

// Shopping items that n8n has not categorized yet (n8n was down at create time).
cronAdd("buylist-categorize-retry", "*/5 * * * *", () => {
  const { retryUncategorized } = require(`${__hooks}/lib/categorize.js`)
  retryUncategorized($app)
})
