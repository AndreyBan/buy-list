routerAdd("PUT", "/api/buylist/push/device", (e) => {
  const { bindDevice, isEnabled, readDevice } = require(`${__hooks}/lib/push.js`)
  const { httpError } = require(`${__hooks}/lib/util.js`)
  if (!isEnabled()) throw httpError(503, "push_unavailable", "Push notifications are unavailable")
  bindDevice(e.app, e.auth.id, readDevice(e.requestInfo().body || {}, true))
  return e.noContent(204)
}, $apis.requireAuth("users"))

routerAdd("DELETE", "/api/buylist/push/device", (e) => {
  const { readDevice, unbindDevice } = require(`${__hooks}/lib/push.js`)
  unbindDevice(e.app, e.auth.id, readDevice(e.requestInfo().body || {}, false))
  return e.noContent(204)
}, $apis.requireAuth("users"))

routerAdd("POST", "/api/buylist/push/device/rotate", (e) => {
  const { isEnabled, readDevice, rotateDevice } = require(`${__hooks}/lib/push.js`)
  const { httpError } = require(`${__hooks}/lib/util.js`)
  if (!isEnabled()) throw httpError(503, "push_unavailable", "Push notifications are unavailable")
  // Both random installation and binding IDs are needed. This route may only replace the token of that binding.
  rotateDevice(e.app, readDevice(e.requestInfo().body || {}, true))
  return e.noContent(204)
})

cronAdd("buylist-push", "* * * * *", () => {
  const { dispatch, isEnabled } = require(`${__hooks}/lib/push.js`)
  if (isEnabled()) dispatch($app, Date.now())
})
