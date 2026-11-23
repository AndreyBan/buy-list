const SCOPE = "https://www.googleapis.com/auth/calendar.app.created"
const TIME_ZONE = "Europe/Moscow"
const ROOT = "/api/buylist/google-calendar"
const API = "https://www.googleapis.com/calendar/v3/calendars"

function config() {
  const { publicBaseUrl } = require(`${__hooks}/lib/util.js`)
  const clientId = $os.getenv("BUYLIST_GOOGLE_CLIENT_ID")
  const clientSecret = $os.getenv("BUYLIST_GOOGLE_CLIENT_SECRET")
  const key = $os.getenv("BUYLIST_GOOGLE_TOKEN_KEY")
  const base = publicBaseUrl()
  if (!clientId || !clientSecret || !/^[\x21-\x7e]{32}$/.test(key) || !/^https:\/\/[^\s?#]+$/.test(base)) return null
  return { clientId, clientSecret, key, redirectUri: base + ROOT + "/callback" }
}

function form(fields) {
  return Object.entries(fields).map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&")
}

function authorizationUrl(settings, state) {
  return "https://accounts.google.com/o/oauth2/v2/auth?" + form({
    client_id: settings.clientId, redirect_uri: settings.redirectUri,
    response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent select_account", state,
  })
}

function googleClient(settings, send = (request) => $http.send(request)) {
  function request(url, method, headers, body, timeout = 7) {
    try {
      const result = send({ url, method, headers, body: body || "", timeout })
      const json = result.json || {}
      return { status: result.statusCode, json, reason: json.error?.errors?.[0]?.reason || json.error }
    } catch (error) {
      // Transport exceptions may contain credentials. Report only a fixed diagnostic code.
      const diagnostic = /deadline exceeded|timed out|timeout/i.test(String(error)) ? "timeout" : "network"
      return { status: 0, json: {}, diagnostic }
    }
  }

  const token = (fields) => request("https://oauth2.googleapis.com/token", "POST",
    { "Content-Type": "application/x-www-form-urlencoded" }, form({
      client_id: settings.clientId, client_secret: settings.clientSecret, ...fields,
    }))

  const calendar = (access, method, path, body, timeout) => request(API + path, method,
    { Authorization: "Bearer " + access, "Content-Type": "application/json" }, body ? JSON.stringify(body) : "", timeout)
  const path = (id) => "/" + encodeURIComponent(id)

  return {
    exchange: (code) => token({ grant_type: "authorization_code", code, redirect_uri: settings.redirectUri }),
    refresh: (refreshToken) => token({ grant_type: "refresh_token", refresh_token: refreshToken }),
    getCalendar: (access, id) => calendar(access, "GET", path(id)),
    // First-time calendar creation can run longer than the regular event calls.
    createCalendar: (access) => calendar(access, "POST", "", { summary: "Buy List", timeZone: TIME_ZONE }, 25),
    insertEvent: (access, id, event) => calendar(access, "POST", path(id) + "/events", event),
    updateEvent: (access, id, eventId, event) => calendar(access, "PATCH", path(id) + "/events" + path(eventId), event),
    deleteEvent: (access, id, eventId) => calendar(access, "DELETE", path(id) + "/events" + path(eventId)),
  }
}

const ok = ({ status }) => status >= 200 && status < 300
const missing = ({ status }) => status === 404 || status === 410
const denied = ({ status, reason }) => status === 401 || (status === 403 && ["forbidden", "insufficientPermissions"].includes(reason))

module.exports = { SCOPE, TIME_ZONE, config, authorizationUrl, googleClient, ok, missing, denied }
