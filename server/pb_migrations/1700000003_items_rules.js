/// <reference path="../pb_data/types.d.ts" />

// Items request-rule hardening: a client may not move an item to another group.

const MEMBER_OF_GROUP = "group.memberships_via_group.user ?= @request.auth.id"

migrate(
  (app) => {
    const items = app.findCollectionByNameOrId("items")
    items.updateRule = MEMBER_OF_GROUP + " && @request.body.group:isset = false"
    app.save(items)
  },
  (app) => {
    const items = app.findCollectionByNameOrId("items")
    items.updateRule = MEMBER_OF_GROUP
    app.save(items)
  },
)
