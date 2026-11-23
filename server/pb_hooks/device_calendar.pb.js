routerAdd("GET", "/api/buylist/device-calendar", (e) => {
  const { snapshot, validDeviceId } = require(`${__hooks}/lib/deviceCalendar.js`)
  const deviceId = e.request.url.query().get("deviceId")
  return e.json(200, snapshot(e.app, e.auth.id, validDeviceId(deviceId) ? deviceId : "", Date.now()))
}, $apis.requireAuth("users"))

routerAdd("PUT", "/api/buylist/device-calendar", (e) => {
  const { setDestination, validDeviceId } = require(`${__hooks}/lib/deviceCalendar.js`)
  const { httpError } = require(`${__hooks}/lib/util.js`)
  const { mode, deviceId, calendarId } = e.requestInfo().body || {}
  if (mode !== "google" && !(mode === "device" && validDeviceId(deviceId) && typeof calendarId === "string" && /^[0-9]{1,19}$/.test(calendarId))) {
    throw httpError(400, "bad_request", "Choose google or provide an Android device and calendar ID")
  }
  setDestination(e.app, e.auth.id, mode === "device" ? { deviceId, calendarId } : null)
  return e.noContent(204)
}, $apis.requireAuth("users"))
