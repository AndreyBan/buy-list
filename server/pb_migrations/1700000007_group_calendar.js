/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const items = app.findCollectionByNameOrId("items")
  const deliveries = app.findCollectionByNameOrId("calendar_reminders")
  deliveries.fields.add(new TextField({ name: "event_summary" }))
  deliveries.fields.add(new BoolField({ name: "retired" }))
  app.save(deliveries)
  app.save(new Collection({
    type: "base",
    name: "group_calendar_dates",
    fields: [
      { type: "relation", name: "item", collectionId: items.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "number", name: "due_at", required: true, onlyInt: true },
      { type: "text", name: "task_key", required: true },
      { type: "text", name: "summary", required: true },
      { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_group_calendar_item ON group_calendar_dates (item)",
      "CREATE INDEX idx_group_calendar_task ON group_calendar_dates (task_key, due_at)",
      "CREATE INDEX idx_group_calendar_date ON group_calendar_dates (due_at)",
    ],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("group_calendar_dates"))
  const deliveries = app.findCollectionByNameOrId("calendar_reminders")
  deliveries.fields.removeByName("event_summary")
  deliveries.fields.removeByName("retired")
  app.save(deliveries)
})
