// Alice helpers: default target group, link lookup. Loaded inside handlers: require(`${__hooks}/lib/alice.js`)

/** First (by creation) non-personal group of the user, otherwise their personal group, otherwise "". */
function defaultGroupId(app, userId) {
  // (a back-relation filter with a @rowid tie-break is ambiguous in SQL, so sort here)
  const ids = app.findRecordsByFilter("memberships", "user = {:u}", "", 0, 0, { u: userId }).map((m) => m.getString("group"))
  const groups = ids.length > 0 ? app.findRecordsByIds("groups", ids) : []
  groups.sort((a, b) => {
    const x = a.getString("created")
    const y = b.getString("created")
    return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1
  })
  const shared = groups.find((g) => !g.getBool("is_personal"))
  if (shared) return shared.id
  const personal = groups.find((g) => g.getBool("is_personal"))
  return personal ? personal.id : ""
}

/** The group Alice writes into for this link: the chosen one while the user is still a member, else the default. */
function targetGroupId(app, link) {
  const { isMember } = require(`${__hooks}/lib/util.js`)
  const userId = link.getString("user")
  const chosen = link.getString("target_group")
  if (chosen && isMember(app, chosen, userId)) return chosen
  return defaultGroupId(app, userId)
}

/** Finds the paired link: by yandex_user_id first, then by application_id. Returns null when unknown. */
function findLink(app, yandexUserId, applicationId) {
  if (yandexUserId) {
    const rows = app.findRecordsByFilter("alice_links", "yandex_user_id = {:y}", "", 1, 0, { y: yandexUserId })
    if (rows.length > 0) return rows[0]
  }
  if (applicationId) {
    const rows = app.findRecordsByFilter("alice_links", "application_id = {:a}", "", 1, 0, { a: applicationId })
    if (rows.length > 0) return rows[0]
  }
  return null
}

/** String field from a request body, trimmed ("" when absent or not a string). */
function bodyString(body, name) {
  return typeof body[name] === "string" ? body[name].trim() : ""
}

module.exports = { defaultGroupId, targetGroupId, findLink, bodyString }
