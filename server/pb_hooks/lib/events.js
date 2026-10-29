// item_events writer, shared by the items model hooks.

/** Appends a history row for `item`. `at` is a PocketBase date string ("YYYY-MM-DD HH:MM:SS.mmmZ"). */
function writeEvent(app, item, action, userId, at) {
  const ev = new Record(app.findCollectionByNameOrId("item_events"))
  ev.set("item", item.id)
  ev.set("group", item.getString("group"))
  ev.set("list", item.getString("list"))
  ev.set("text", item.getString("text"))
  ev.set("category", item.getString("category"))
  ev.set("action", action)
  ev.set("user", userId)
  ev.set("at", at)
  app.save(ev)
}

function nowDate() {
  return new Date().toISOString().replace("T", " ")
}

module.exports = { writeEvent, nowDate }
