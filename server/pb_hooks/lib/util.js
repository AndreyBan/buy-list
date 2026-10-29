// Shared helpers. Loaded inside handlers: require(`${__hooks}/lib/util.js`)

const CATEGORIES = ["Овощи и фрукты", "Молочное и яйца", "Мясо и рыба", "Хлеб и выпечка", "Бакалея", "Напитки", "Замороженное", "Сладкое и снеки", "Бытовая химия", "Гигиена", "Аптека", "Для дома", "Другое"]

/** Comparison key for item text (same algorithm as the bot and the mobile app). */
function normalizeKey(s) {
  return String(s).toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

/** JSON error with a stable machine code, e.g. throw httpError(403, "forbidden", "..."). */
function httpError(status, code, message) {
  return new ApiError(status, message, { code: new ValidationError(code, message) })
}

/** Throws 401 unless the request carries the shared n8n <-> PocketBase secret. */
function requireSecret(e) {
  const expected = $os.getenv("BUYLIST_SECRET")
  const got = e.request.header.get("X-Buylist-Secret")
  if (!expected || got !== expected) {
    throw httpError(401, "unauthorized", "Invalid or missing secret")
  }
}

function isMember(app, groupId, userId) {
  if (!groupId || !userId) return false
  const rows = app.findRecordsByFilter("memberships", "group = {:g} && user = {:u}", "", 1, 0, { g: groupId, u: userId })
  return rows.length > 0
}

/** PUBLIC_BASE_URL without trailing slashes. Every link we hand out is built from it (the server may live under a path prefix). */
function publicBaseUrl() {
  return ($os.getenv("PUBLIC_BASE_URL") || "").replace(/\/+$/, "")
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

module.exports = { CATEGORIES, normalizeKey, httpError, requireSecret, isMember, publicBaseUrl, escapeHtml }
