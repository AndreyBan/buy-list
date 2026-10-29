// Asks n8n to categorize shopping items. Failures are swallowed: an item without a category is
// retried by the cron job and shown under "Другое" meanwhile.

/** POST {BUYLIST_N8N_URL}/webhook/buylist-categorize {itemId, text}. Never throws. */
function requestCategory(item) {
  try {
    const base = ($os.getenv("BUYLIST_N8N_URL") || "").replace(/\/+$/, "")
    if (!base) return
    $http.send({
      url: base + "/webhook/buylist-categorize",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Buylist-Secret": $os.getenv("BUYLIST_SECRET") || "" },
      body: JSON.stringify({ itemId: item.id, text: item.getString("text") }),
      timeout: 3,
    })
  } catch (_) {
    // n8n down / slow: the retry cron picks the item up later
  }
}

function needsCategory(item) {
  return item.getString("list") === "shopping" && item.getString("category") === "" && !item.getBool("deleted")
}

/** Cron body: up to 20 live shopping items without category, older than 2 minutes, newest first. */
function retryUncategorized(app) {
  const cutoff = new Date(Date.now() - 2 * 60 * 1000).toISOString().replace("T", " ")
  const rows = app.findRecordsByFilter(
    "items",
    'list = "shopping" && category = "" && deleted = false && created < {:cutoff}',
    "-created",
    20,
    0,
    { cutoff },
  )
  for (const item of rows) requestCategory(item)
  return rows.length
}

module.exports = { requestCategory, needsCategory, retryUncategorized }
