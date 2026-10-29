// Items: request-level ownership fields, history (item_events), categorization.
// Handlers cannot see file-scope variables, so shared code is required inside each handler.

// Client create: created_by is always the caller (superusers keep whatever they send).
onRecordCreateRequest((e) => {
  if (e.auth && e.auth.collection().name === "users") e.record.set("created_by", e.auth.id)
  e.next()
}, "items")

// Client update: when done flips to true, done_by / done_at are the caller and now.
// The caller is also published for the model hook, which records who undid / deleted the item.
onRecordUpdateRequest((e) => {
  const { nowDate } = require(`${__hooks}/lib/events.js`)
  const key = "item-actor:" + e.record.id // read by the model hook below
  const isUser = e.auth && e.auth.collection().name === "users"
  if (isUser && !e.record.original().getBool("done") && e.record.getBool("done")) {
    e.record.set("done_by", e.auth.id)
    e.record.set("done_at", nowDate())
  }
  if (isUser) $app.store().set(key, e.auth.id)
  try {
    e.next()
  } finally {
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
