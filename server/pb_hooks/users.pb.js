// Every new user gets a personal group ("Личное") and a membership in it.
onRecordAfterCreateSuccess((e) => {
  const groups = $app.findCollectionByNameOrId("groups")
  const group = new Record(groups)
  group.set("name", "Личное")
  group.set("owner", e.record.id)
  group.set("is_personal", true)
  $app.save(group)

  const memberships = $app.findCollectionByNameOrId("memberships")
  const m = new Record(memberships)
  m.set("group", group.id)
  m.set("user", e.record.id)
  $app.save(m)

  e.next()
}, "users")

// Test-only: exposes normalizeKey so the shared cases can be verified against the mobile app.
// Active only when BUYLIST_SECRET is set to the test value and the request carries it.
routerAdd("GET", "/api/buylist/debug/normalize", (e) => {
  const { normalizeKey, requireSecret, httpError } = require(`${__hooks}/lib/util.js`)
  if ($os.getenv("BUYLIST_SECRET") !== "test-secret") {
    throw httpError(404, "not_found", "Not found")
  }
  requireSecret(e)
  return e.json(200, { key: normalizeKey(e.request.url.query().get("s") || "") })
})
