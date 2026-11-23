const MINUTE = 60_000
const WINDOW = 5 * MINUTE
const RETRY_FOR = 60 * MINUTE
const BATCH_SIZE = 15

const eligibleEvents = `
  FROM item_events AS event
  JOIN items AS item ON item.id = event.item AND item.deleted = 0
  JOIN groups AS grp ON grp.id = event.\`group\` AND grp.is_personal = 0
  JOIN memberships AS member ON member.\`group\` = grp.id
    AND member.user != event.user AND member.joined_at <= event.at
  JOIN push_devices AS device ON device.user = member.user
    AND device.enabled = 1 AND device.token != '' AND device.enabled_at <= event.at
  WHERE event.action = 'created' AND event.user != ''
    AND event.at >= {:from} AND event.at < {:to}
`

function isEnabled() {
  return $os.getenv("BUYLIST_PUSH_ENABLED") === "1" && !!$os.getenv("BUYLIST_N8N_URL") && !!$os.getenv("BUYLIST_SECRET")
}

function readDevice(body, needsToken) {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const { installationId, bindingId, revision, token } = body
  if (typeof installationId !== "string" || !uuid.test(installationId) ||
      typeof bindingId !== "string" || !uuid.test(bindingId) ||
      !Number.isSafeInteger(revision) || revision < 1 ||
      (needsToken && (typeof token !== "string" || !/^[\x21-\x7e]{20,4096}$/.test(token)))) {
    throw httpError(400, "bad_device", "Invalid push device")
  }
  return { installationId, bindingId, revision, token }
}

function findDevice(app, installationId) {
  return app.findRecordsByFilter("push_devices", "installation_id = {:id}", "", 1, 0, { id: installationId })[0]
}

function bindDevice(app, user, registration) {
  updateToken(app, user, registration)
}

function rotateDevice(app, registration) {
  // Check the binding before obtaining SQLite's writer lock, then verify it again inside the transaction.
  if (!canRotate(findDevice(app, registration.installationId), registration.bindingId)) throw bindingNotFound()
  updateToken(app, null, registration)
}

function canRotate(device, bindingId) {
  return device && device.getBool("enabled") && device.getString("binding_id") === bindingId
}

function bindingNotFound() {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  return httpError(404, "binding_not_found", "Push binding was not found")
}

function updateToken(app, user, { installationId, bindingId, revision, token }) {
  const { httpError } = require(`${__hooks}/lib/util.js`)
  let tokenInUse = false
  let bindingMissing = false
  app.runInTransaction((tx) => {
    const existing = findDevice(tx, installationId)
    if (!user && !canRotate(existing, bindingId)) {
      bindingMissing = true
      return
    }
    if (existing && revision <= existing.getInt("revision")) return
    const owner = user || existing.getString("user")
    const sameBinding = existing?.getString("binding_id") === bindingId && existing.getString("user") === owner
    if (sameBinding && !existing.getBool("enabled")) return
    const holder = tx.findRecordsByFilter("push_devices", "token = {:token}", "", 1, 0, { token })[0]
    if (holder && holder.id !== existing?.id) {
      tokenInUse = true
      return
    }
    const device = existing || new Record(tx.findCollectionByNameOrId("push_devices"))
    if (!sameBinding) assignBinding(device, owner, installationId, bindingId)
    device.set("revision", revision)
    device.set("token", token)
    device.set("enabled", true)
    tx.save(device)
  })
  if (bindingMissing) throw bindingNotFound()
  if (tokenInUse) throw httpError(409, "token_in_use", "Push token belongs to another installation")
}

function assignBinding(device, user, installationId, bindingId) {
  device.set("installation_id", installationId)
  device.set("binding_id", bindingId)
  device.set("user", user)
  device.set("enabled_at", date(Date.now()))
}

function unbindDevice(app, user, { installationId, bindingId, revision }) {
  app.runInTransaction((tx) => {
    const existing = findDevice(tx, installationId)
    if (existing && existing.getInt("revision") >= revision) return
    if (existing && existing.getString("user") !== user) {
      if (existing.getString("binding_id") === bindingId) return
      // A newer account can revoke its own pending registration before its PUT arrives.
      // Preserve the current owner's binding while making that old PUT obsolete.
      existing.set("revision", revision)
      tx.save(existing)
      return
    }
    const device = existing || new Record(tx.findCollectionByNameOrId("push_devices"))
    assignBinding(device, user, installationId, bindingId)
    device.set("revision", revision)
    device.set("token", "")
    device.set("enabled", false)
    tx.save(device)
  })
}

function date(ms) {
  return new Date(ms).toISOString().replace("T", " ")
}

function enqueue(tx, now) {
  const end = Math.floor(now / WINDOW) * WINDOW
  const rows = arrayOf(new DynamicModel({ device: "", groupId: "", list: "", binding: "", start: 0 }))
  tx.db().newQuery(`
    WITH candidates AS (
      SELECT DISTINCT device.id AS device, grp.id AS groupId, event.list, device.binding_id AS binding,
        (CAST(strftime('%s', event.at) AS INTEGER) / 300) * 300000 AS start
      ${eligibleEvents}
    )
    SELECT candidates.* FROM candidates
    WHERE NOT EXISTS (
      SELECT 1 FROM push_deliveries AS job WHERE job.device = candidates.device
        AND job.\`group\` = candidates.groupId AND job.list = candidates.list AND job.window_start = candidates.start
    )
  `).bind({ from: date(end - RETRY_FOR), to: date(end) }).all(rows)
  const collection = tx.findCollectionByNameOrId("push_deliveries")
  for (const row of rows) {
    if (row.start + WINDOW + RETRY_FOR <= now) continue
    const job = new Record(collection)
    job.set("device", row.device)
    job.set("group", row.groupId)
    job.set("list", row.list)
    job.set("binding_id", row.binding)
    job.set("window_start", row.start)
    job.set("next_attempt", now)
    tx.save(job)
  }
}

function claim(app, now) {
  let jobs = []
  app.runInTransaction((tx) => {
    // Expired windows are never enqueued again. Keep finished jobs until then for deduplication.
    tx.db().newQuery("DELETE FROM push_deliveries WHERE window_start <= {:expired}")
      .bind({ expired: now - WINDOW - RETRY_FOR }).execute()
    enqueue(tx, now)
    jobs = tx.findRecordsByFilter("push_deliveries", "finished = false && next_attempt <= {:now}", "next_attempt,id", BATCH_SIZE, 0, { now })
    for (const job of jobs) {
      job.set("next_attempt", now + MINUTE) // lease for this batch (max 15 requests with 3 s timeout)
      tx.save(job)
    }
  })
  return jobs
}

function getRecipient(app, job) {
  const start = job.getInt("window_start")
  const rows = arrayOf(new DynamicModel({ token: "", userId: "", name: "" }))
  app.db().newQuery(`
    SELECT device.token, device.user AS userId, grp.name
    ${eligibleEvents}
      AND device.id = {:device} AND device.binding_id = {:binding}
      AND grp.id = {:group} AND event.list = {:list}
    LIMIT 1
  `).bind({
    from: date(start), to: date(start + WINDOW), device: job.getString("device"),
    binding: job.getString("binding_id"), group: job.getString("group"), list: job.getString("list"),
  }).all(rows)
  return rows[0]
}

function send(job, recipient, now) {
  const list = job.getString("list")
  const data = {
    deliveryId: job.id,
    recipientId: recipient.userId,
    bindingId: job.getString("binding_id"),
    groupId: job.getString("group"),
    list,
    title: Array.from(recipient.name).slice(0, 100).join("") + (list === "shopping" ? " · Покупки" : " · Дела"),
    body: "Добавлены новые пункты",
  }
  const ttl = Math.max(0, Math.floor((job.getInt("window_start") + WINDOW + RETRY_FOR - now) / 1000))
  try {
    const res = $http.send({
      url: $os.getenv("BUYLIST_N8N_URL").replace(/\/+$/, "") + "/webhook/buylist-push",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Buylist-Secret": $os.getenv("BUYLIST_SECRET") },
      body: JSON.stringify({ token: recipient.token, data, ttl }),
      timeout: 3,
    })
    if (res.statusCode === 200 && res.json) return res.json
  } catch (_) {
    // Network failure or malformed response. The job remains available for retry.
  }
  return { result: "retry" }
}

function settle(app, job, recipient, outcome, now) {
  app.runInTransaction((tx) => {
    const current = tx.findRecordsByFilter("push_deliveries", "id = {:id}", "", 1, 0, { id: job.id })[0]
    if (!current || current.getInt("next_attempt") !== job.getInt("next_attempt")) return
    if (outcome.result === "unregistered") {
      const device = tx.findRecordById("push_devices", job.getString("device"))
      if (device.getString("token") === recipient.token && device.getString("binding_id") === job.getString("binding_id")) {
        device.set("token", "")
        tx.save(device)
      } else {
        // An updated token may already be registered. Retry with that token.
        outcome = { result: "retry" }
      }
    }
    if (["sent", "unregistered", "rejected", "skipped"].includes(outcome.result)) {
      current.set("finished", true)
    } else {
      const retrySeconds = Math.max(60, Math.min(3600, Number(outcome.retryAfter) || 0))
      current.set("next_attempt", now + retrySeconds * 1000)
    }
    tx.save(current)
  })
}

function dispatch(app, now) {
  for (const job of claim(app, now)) {
    const recipient = getRecipient(app, job)
    const outcome = recipient ? send(job, recipient, now) : { result: "skipped" }
    if (outcome.result === "rejected") console.warn("FCM rejected push delivery", job.id)
    settle(app, job, recipient, outcome, now)
  }
}

module.exports = { bindDevice, dispatch, isEnabled, readDevice, rotateDevice, unbindDevice }
