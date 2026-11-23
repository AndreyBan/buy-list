routerAdd("GET", "/api/buylist/google-calendar/status", (e) => {
  const { config } = require(`${__hooks}/lib/googleCalendar.js`)
  const { findLink } = require(`${__hooks}/lib/calendarConnection.js`)
  const status = config() ? findLink(e.app, e.auth.id)?.getString("status") || "disconnected" : "unavailable"
  return e.json(200, { status })
}, $apis.requireAuth("users"))

routerAdd("POST", "/api/buylist/google-calendar/connect", (e) => {
  const { config } = require(`${__hooks}/lib/googleCalendar.js`)
  const { beginConnection } = require(`${__hooks}/lib/calendarConnection.js`)
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const settings = config()
  if (!settings) throw httpError(503, "calendar_unavailable", "Google Calendar is not configured")
  const authorizationUrl = beginConnection(e.app, e.auth.id, settings)
  if (!authorizationUrl) throw httpError(409, "calendar_busy", "Calendar sync is in progress")
  return e.json(200, { authorizationUrl })
}, $apis.requireAuth("users"))

routerAdd("GET", "/api/buylist/google-calendar/callback", (e) => {
  const { config, googleClient } = require(`${__hooks}/lib/googleCalendar.js`)
  const { finishConnection } = require(`${__hooks}/lib/calendarConnection.js`)
  const query = e.request.url.query()
  const settings = config()
  let diagnostic = settings ? "callback" : "config"
  const knownErrors = ["access_denied", "admin_policy_enforced", "invalid_client", "invalid_grant", "invalid_scope",
    "unauthorized_client", "redirect_uri_mismatch", "accessNotConfigured", "insufficientPermissions", "forbidden", "rateLimitExceeded"]
  const success = settings && finishConnection(e.app, settings, googleClient(settings), {
    state: query.get("state"), code: query.get("code"), error: query.get("error"),
  }, (stage, response) => {
    // Only emit fixed stage/reason values. Google responses and the callback query can contain secrets.
    const status = response && Number.isInteger(response.status) ? `-${response.status}` : ""
    const reason = knownErrors.includes(response?.reason) ? `-${response.reason}` : ""
    const transport = response?.status === 0 && ["timeout", "network"].includes(response.diagnostic) ? `-${response.diagnostic}` : ""
    diagnostic = stage + status + reason + transport
  })
  e.response.header().set("Cache-Control", "no-store")
  e.response.header().set("Referrer-Policy", "no-referrer")
  const text = success ? "Google Календарь подключён. Вернитесь в Buy List." :
    `Подключение не завершено. Вернитесь в настройки Buy List и попробуйте снова. Код ошибки <code>${diagnostic}</code>.`
  return e.html(success ? 200 : 400, `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Buy List</title><p>${text}</p></html>`)
})

routerAdd("DELETE", "/api/buylist/google-calendar/connection", (e) => {
  const { disconnect } = require(`${__hooks}/lib/calendarConnection.js`)
  const { httpError } = require(`${__hooks}/lib/util.js`)
  if (!disconnect(e.app, e.auth.id)) throw httpError(409, "calendar_busy", "Calendar sync is in progress")
  return e.noContent(204)
}, $apis.requireAuth("users"))

cronAdd("buylist-calendar", "* * * * *", () => {
  const { config, googleClient } = require(`${__hooks}/lib/googleCalendar.js`)
  const { syncReminders } = require(`${__hooks}/lib/calendarReminders.js`)
  const settings = config()
  if (settings) syncReminders($app, settings, googleClient(settings), Date.now())
})
