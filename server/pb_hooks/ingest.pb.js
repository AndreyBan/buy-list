// POST /api/buylist/ingest: items from the voice flow (n8n) with duplicate matching.

routerAdd("POST", "/api/buylist/ingest", (e) => {
  const { httpError, isMember } = require(`${__hooks}/lib/util.js`)
  const { ingest, parseIngestItems } = require(`${__hooks}/lib/ingest.js`)

  const body = e.requestInfo().body || {}
  const opId = typeof body.opId === "string" ? body.opId.trim() : ""
  const groupId = typeof body.groupId === "string" ? body.groupId.trim() : ""
  if (!opId) throw httpError(400, "bad_request", "opId is required")
  if (!groupId) throw httpError(400, "bad_request", "groupId is required")

  const items = parseIngestItems(body.items)

  if (!isMember($app, groupId, e.auth.id)) throw httpError(403, "forbidden", "Not a member of this group")

  const source = body.source === "alice" || body.source === "text" ? body.source : "voice"
  const res = ingest($app, { opId, groupId, userId: e.auth.id, source, items })
  return e.json(200, { items: res.items })
}, $apis.requireAuth())
