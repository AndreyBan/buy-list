/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const users = app.findCollectionByNameOrId("users")
  const links = new Collection({
    type: "base",
    name: "calendar_links",
    fields: [
      { type: "relation", name: "user", collectionId: users.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "select", name: "status", required: true, maxSelect: 1, values: ["disconnected", "connected", "reconnect_required"] },
      { type: "text", name: "calendar_id" },
      { type: "text", name: "refresh_token" },
      { type: "text", name: "oauth_state" },
      { type: "number", name: "oauth_expires", onlyInt: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_calendar_links_user ON calendar_links (user)",
      "CREATE UNIQUE INDEX idx_calendar_links_state ON calendar_links (oauth_state) WHERE oauth_state != ''",
    ],
  })
  app.save(links)

  app.save(new Collection({
    type: "base",
    name: "calendar_reminders",
    fields: [
      { type: "relation", name: "connection", collectionId: links.id, required: true, maxSelect: 1, cascadeDelete: true },
      // Keep the item ID after a group is deleted so the worker can remove its event.
      { type: "text", name: "item_id", required: true },
      { type: "text", name: "group_id", required: true },
      { type: "text", name: "task_key", required: true },
      { type: "text", name: "summary", required: true },
      { type: "number", name: "due_at", required: true, onlyInt: true },
      { type: "number", name: "next_attempt", onlyInt: true },
      { type: "number", name: "failures", onlyInt: true },
      { type: "text", name: "event_id" },
      { type: "number", name: "event_at", onlyInt: true },
      { type: "number", name: "writing_at", onlyInt: true },
      { type: "bool", name: "deleting" },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_calendar_reminder_item ON calendar_reminders (connection, item_id)",
      "CREATE INDEX idx_calendar_reminder_task ON calendar_reminders (connection, group_id, task_key)",
      "CREATE INDEX idx_calendar_reminder_due ON calendar_reminders (next_attempt)",
    ],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("calendar_reminders"))
  app.delete(app.findCollectionByNameOrId("calendar_links"))
})
