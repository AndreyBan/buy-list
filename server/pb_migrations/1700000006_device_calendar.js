/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const users = app.findCollectionByNameOrId("users")
  const items = app.findCollectionByNameOrId("items")
  const user = { type: "relation", name: "user", collectionId: users.id, required: true, maxSelect: 1, cascadeDelete: true }
  const calendar = { type: "text", name: "calendar_id", required: true, max: 19 }

  app.save(new Collection({
    type: "base", name: "calendar_destinations",
    fields: [user, { type: "text", name: "device_id", required: true, max: 36 }, calendar],
    indexes: ["CREATE UNIQUE INDEX idx_calendar_destination_user ON calendar_destinations (user)"],
  }))

  app.save(new Collection({
    type: "base", name: "device_calendar_reminders",
    fields: [
      user,
      { type: "text", name: "device_id", required: true, max: 36 },
      calendar,
      { type: "relation", name: "item", collectionId: items.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "text", name: "task_key", required: true },
      { type: "text", name: "title", required: true },
      { type: "number", name: "starts_at", required: true, onlyInt: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_device_calendar_item ON device_calendar_reminders (user, device_id, item)",
      "CREATE INDEX idx_device_calendar_task ON device_calendar_reminders (user, device_id, task_key, starts_at)",
      "CREATE INDEX idx_device_calendar_start ON device_calendar_reminders (starts_at)",
    ],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("device_calendar_reminders"))
  app.delete(app.findCollectionByNameOrId("calendar_destinations"))
})
