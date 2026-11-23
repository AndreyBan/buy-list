const DESTINATIONS = "calendar_destinations"
const REMINDERS = "device_calendar_reminders"

function preference(app, user) {
  return app.findRecordsByFilter(DESTINATIONS, "user = {:user}", "", 1, 0, { user })[0]
}

function destination(app, user) {
  const row = preference(app, user)
  return row && { deviceId: row.getString("device_id"), calendarId: row.getString("calendar_id") }
}

function setDestination(app, user, target) {
  const { syncMemberReminders } = require(`${__hooks}/lib/groupCalendar.js`)
  app.runInTransaction((tx) => {
    const current = preference(tx, user)
    if (target) {
      const row = current || new Record(tx.findCollectionByNameOrId(DESTINATIONS))
      row.set("user", user)
      row.set("device_id", target.deviceId)
      row.set("calendar_id", target.calendarId)
      tx.save(row)
    } else if (current) {
      tx.delete(current)
    }
    syncMemberReminders(tx, user)
  })
}

function snapshot(app, user, deviceId, now) {
  const target = destination(app, user)
  const reminders = deviceId ? app.findRecordsByFilter(
    REMINDERS, 'user = {:user} && device_id = {:deviceId} && starts_at > {:now} && item.done = false && item.deleted = false && item.list = "todo" && item.group.memberships_via_group.user ?= {:user}',
    "starts_at,id", 0, 0, { user, deviceId, now },
  ).map((row) => ({ id: row.id, title: row.getString("title"), startsAt: row.getInt("starts_at"), calendarId: row.getString("calendar_id") })) : []
  const selectedHere = Boolean(target && deviceId === target.deviceId)
  return { mode: target ? "device" : "google", selectedHere, calendarId: selectedHere ? target.calendarId : "", reminders }
}

function findScheduledDeviceItem(app, user, deviceId, group, key, now) {
  const [row] = app.findRecordsByFilter(REMINDERS,
    'user = {:user} && device_id = {:deviceId} && task_key = {:key} && starts_at > {:now} && item.group = {:group} && item.list = "todo" && item.deleted = false',
    "-starts_at,id", 1, 0, { user, deviceId, group, key, now })
  if (row) return { item: app.findRecordById("items", row.getString("item")), row }
}

function saveDeviceReminder(app, user, { deviceId, calendarId }, item, reminder, from) {
  let row = app.findRecordsByFilter(REMINDERS, "user = {:user} && device_id = {:deviceId} && item = {:item}", "", 1, 0,
    { user, deviceId, item: item.id })[0] || from
  if (!row) {
    row = new Record(app.findCollectionByNameOrId(REMINDERS))
    row.set("user", user)
    row.set("device_id", deviceId)
  }
  if (row.getInt("starts_at") <= Date.now()) row.set("calendar_id", calendarId)
  row.set("item", item.id)
  row.set("task_key", reminder.taskKey)
  row.set("title", reminder.summary)
  row.set("starts_at", reminder.dueAt)
  app.save(row)
}

function validDeviceId(id) {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
}

module.exports = { destination, setDestination, snapshot, findScheduledDeviceItem, saveDeviceReminder, validDeviceId }
