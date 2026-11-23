/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const users = app.findCollectionByNameOrId("users")
  const groups = app.findCollectionByNameOrId("groups")
  const devices = new Collection({
    type: "base",
    name: "push_devices",
    fields: [
      { type: "relation", name: "user", collectionId: users.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "text", name: "installation_id", required: true, max: 36 },
      { type: "text", name: "binding_id", required: true, max: 36 },
      { type: "number", name: "revision", required: true, onlyInt: true, min: 1 },
      { type: "text", name: "token", max: 4096 },
      { type: "bool", name: "enabled" },
      { type: "date", name: "enabled_at", required: true },
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_push_installation ON push_devices (installation_id)',
      "CREATE UNIQUE INDEX idx_push_token ON push_devices (token) WHERE token != ''",
      'CREATE INDEX idx_push_user ON push_devices (`user`, enabled)',
    ],
  })
  app.save(devices)
  app.save(new Collection({
    type: "base",
    name: "push_deliveries",
    fields: [
      { type: "relation", name: "device", collectionId: devices.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "relation", name: "group", collectionId: groups.id, required: true, maxSelect: 1, cascadeDelete: true },
      { type: "select", name: "list", required: true, maxSelect: 1, values: ["shopping", "todo"] },
      { type: "text", name: "binding_id", required: true, max: 36 },
      { type: "number", name: "window_start", required: true, onlyInt: true },
      { type: "number", name: "next_attempt", required: true, onlyInt: true },
      { type: "bool", name: "finished" },
    ],
    indexes: [
      'CREATE UNIQUE INDEX idx_push_delivery_window ON push_deliveries (device, `group`, list, window_start)',
      'CREATE INDEX idx_push_due ON push_deliveries (finished, next_attempt)',
      'CREATE INDEX idx_push_window_start ON push_deliveries (window_start)',
    ],
  }))
  const events = app.findCollectionByNameOrId("item_events")
  events.addIndex("idx_item_events_action_at", false, "action, at", "")
  app.save(events)
}, (app) => {
  const events = app.findCollectionByNameOrId("item_events")
  events.removeIndex("idx_item_events_action_at")
  app.save(events)
  app.delete(app.findCollectionByNameOrId("push_deliveries"))
  app.delete(app.findCollectionByNameOrId("push_devices"))
})
