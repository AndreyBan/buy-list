/// <reference path="../pb_data/types.d.ts" />

// Initial schema: users tweaks, groups, memberships, invites, items, item_events, alice_links, ingest_ops.
// Rules are PocketBase API rules; `null` means "superuser / server code only".

const MEMBER_OF_GROUP = "group.memberships_via_group.user ?= @request.auth.id"

migrate(
  (app) => {
    // --- users -----------------------------------------------------------
    const users = app.findCollectionByNameOrId("users")
    users.fields.add(new TextField({ name: "color" }))
    users.createRule = null // accounts are created by server code only (invite flow)
    users.passwordAuth.enabled = false
    users.otp.enabled = true
    users.otp.length = 6
    users.otp.duration = 600
    users.authToken.duration = 2592000
    app.save(users)

    // --- groups (rules that reference memberships are set after it exists)
    const groups = new Collection({
      type: "base",
      name: "groups",
      fields: [
        { type: "text", name: "name", required: true },
        { type: "relation", name: "owner", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
        { type: "bool", name: "is_personal" },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
    })
    app.save(groups)

    // --- memberships -----------------------------------------------------
    const memberships = new Collection({
      type: "base",
      name: "memberships",
      fields: [
        { type: "relation", name: "group", collectionId: groups.id, required: true, maxSelect: 1, cascadeDelete: true },
        { type: "relation", name: "user", collectionId: users.id, required: true, maxSelect: 1, cascadeDelete: true },
        { type: "autodate", name: "joined_at", onCreate: true },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_memberships_group_user ON memberships (`group`, `user`)"],
      listRule: "group.memberships_via_group.user ?= @request.auth.id",
      viewRule: "group.memberships_via_group.user ?= @request.auth.id",
      createRule: null,
      updateRule: null,
      deleteRule: null,
    })
    app.save(memberships)

    groups.listRule = "memberships_via_group.user ?= @request.auth.id"
    groups.viewRule = "memberships_via_group.user ?= @request.auth.id"
    groups.createRule = '@request.auth.id != ""'
    // members may rename; ownership / personal flag are server-managed
    groups.updateRule =
      "memberships_via_group.user ?= @request.auth.id && @request.body.owner:isset = false && @request.body.is_personal:isset = false"
    groups.deleteRule = "owner = @request.auth.id && is_personal = false"
    app.save(groups)

    // --- invites ---------------------------------------------------------
    app.save(
      new Collection({
        type: "base",
        name: "invites",
        fields: [
          { type: "relation", name: "group", collectionId: groups.id, required: true, maxSelect: 1, cascadeDelete: true },
          { type: "text", name: "token", required: true },
          { type: "relation", name: "created_by", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
          { type: "date", name: "expires_at" },
          { type: "bool", name: "revoked" },
          { type: "text", name: "email" },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: ["CREATE UNIQUE INDEX idx_invites_token ON invites (token)"],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )

    // --- items -----------------------------------------------------------
    app.save(
      new Collection({
        type: "base",
        name: "items",
        fields: [
          { type: "relation", name: "group", collectionId: groups.id, required: true, maxSelect: 1, cascadeDelete: true },
          { type: "select", name: "list", required: true, maxSelect: 1, values: ["shopping", "todo"] },
          { type: "text", name: "text", required: true },
          { type: "text", name: "qty" },
          { type: "text", name: "category" },
          { type: "bool", name: "done" },
          { type: "relation", name: "done_by", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
          { type: "date", name: "done_at" },
          { type: "relation", name: "created_by", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
          { type: "select", name: "source", maxSelect: 1, values: ["text", "voice", "alice"] },
          { type: "bool", name: "deleted" },
          { type: "autodate", name: "created", onCreate: true },
          { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
        ],
        indexes: ["CREATE INDEX idx_items_group_updated ON items (`group`, updated)"],
        listRule: MEMBER_OF_GROUP,
        viewRule: MEMBER_OF_GROUP,
        createRule: MEMBER_OF_GROUP,
        updateRule: MEMBER_OF_GROUP,
        deleteRule: null,
      }),
    )
    const items = app.findCollectionByNameOrId("items")

    // --- item_events -----------------------------------------------------
    app.save(
      new Collection({
        type: "base",
        name: "item_events",
        fields: [
          { type: "relation", name: "item", collectionId: items.id, maxSelect: 1, cascadeDelete: true },
          { type: "relation", name: "group", collectionId: groups.id, maxSelect: 1, cascadeDelete: true },
          { type: "select", name: "list", maxSelect: 1, values: ["shopping", "todo"] },
          { type: "text", name: "text" },
          { type: "text", name: "category" },
          { type: "select", name: "action", required: true, maxSelect: 1, values: ["created", "done", "undone", "deleted"] },
          { type: "relation", name: "user", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
          { type: "date", name: "at" },
        ],
        listRule: "user = @request.auth.id",
        viewRule: "user = @request.auth.id",
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )

    // --- alice_links -----------------------------------------------------
    app.save(
      new Collection({
        type: "base",
        name: "alice_links",
        fields: [
          { type: "relation", name: "user", collectionId: users.id, required: true, maxSelect: 1, cascadeDelete: true },
          { type: "text", name: "yandex_user_id" },
          { type: "text", name: "application_id" },
          { type: "relation", name: "target_group", collectionId: groups.id, maxSelect: 1, cascadeDelete: false },
          { type: "text", name: "pairing_code" },
          { type: "date", name: "code_expires_at" },
        ],
        indexes: ["CREATE UNIQUE INDEX idx_alice_links_user ON alice_links (`user`)"],
        listRule: "user = @request.auth.id",
        viewRule: "user = @request.auth.id",
        createRule: null,
        // only target_group may be changed by the client (enforced in the hook of a later task)
        updateRule: "user = @request.auth.id",
        deleteRule: null,
      }),
    )

    // --- ingest_ops ------------------------------------------------------
    app.save(
      new Collection({
        type: "base",
        name: "ingest_ops",
        fields: [
          { type: "text", name: "op_id", required: true },
          { type: "json", name: "result", maxSize: 2000000 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: ["CREATE UNIQUE INDEX idx_ingest_ops_op_id ON ingest_ops (op_id)"],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )
  },
  (app) => {
    for (const name of ["ingest_ops", "alice_links", "item_events", "items", "invites", "memberships", "groups"]) {
      app.delete(app.findCollectionByNameOrId(name))
    }
    const users = app.findCollectionByNameOrId("users")
    users.fields.removeByName("color")
    users.createRule = ""
    users.passwordAuth.enabled = true
    users.otp.enabled = false
    app.save(users)
  },
)
