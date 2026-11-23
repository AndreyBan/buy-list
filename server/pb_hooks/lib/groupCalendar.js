const DATES = "group_calendar_dates"

function sharedGroup(app, group) {
  return !app.findRecordById("groups", group).getBool("is_personal")
}

function groupDate(app, item) {
  return app.findRecordsByFilter(DATES, "item = {:item}", "", 1, 0, { item })[0]
}

function scheduledGroupItem(app, group, taskKey, now) {
  const [date] = app.findRecordsByFilter(DATES,
    'task_key = {:taskKey} && due_at > {:now} && item.group = {:group} && item.list = "todo" && item.deleted = false',
    "-updated,-id", 1, 0, { group, taskKey, now })
  return date && app.findRecordById("items", date.getString("item"))
}

function deliver(app, user, item, reminder, legacy) {
  const { calendarTarget, saveReminder } = require(`${__hooks}/lib/calendarReminders.js`)
  const { saveDeviceReminder } = require(`${__hooks}/lib/deviceCalendar.js`)
  const values = { user, item: item.id }
  const [google] = app.findRecordsByFilter("calendar_reminders", "connection.user = {:user} && item_id = {:item}", "", 1, 0, values)
  const devices = app.findRecordsByFilter("device_calendar_reminders", "user = {:user} && item = {:item}", "", 0, 0, values)

  // A calendar change applies to new tasks. Keep the recipient's existing copies on their original calendars.
  if (google || devices.length) {
    if (google) saveReminder(app, google.getString("connection"), item, reminder)
    for (const row of devices) {
      saveDeviceReminder(app, user, { deviceId: row.getString("device_id"), calendarId: row.getString("calendar_id") }, item, reminder, row)
    }
    return
  }

  const target = calendarTarget(app, user)
  if (target?.device) saveDeviceReminder(app, user, target.device, item, reminder, legacy)
  else if (target) saveReminder(app, target.connectionId, item, reminder, legacy)
}

function saveGroupReminder(app, item, reminder, author, legacy) {
  const date = groupDate(app, item.id) || new Record(app.findCollectionByNameOrId(DATES))
  date.set("item", item.id)
  date.set("due_at", reminder.dueAt)
  date.set("task_key", reminder.taskKey)
  date.set("summary", reminder.summary)
  app.save(date)

  const members = app.findRecordsByFilter("memberships", "group = {:group}", "", 0, 0, { group: item.getString("group") })
  for (const member of members) {
    const user = member.getString("user")
    deliver(app, user, item, reminder, user === author ? legacy : undefined)
  }
}

function editGroupReminder(app, item, previousText, now) {
  const { typedReminder } = require(`${__hooks}/lib/typedReminder.js`)
  const { markFutureRemindersForDeletion } = require(`${__hooks}/lib/calendarReminders.js`)
  const date = groupDate(app, item.id)
  const previous = date && { text: previousText, dueAt: date.getInt("due_at") }
  const reminder = typedReminder(item.getString("text"), "", now, previous)
  if (reminder) {
    saveGroupReminder(app, item, reminder)
    return
  }
  if (!date) return
  app.delete(date)
  const values = { item: item.id }
  for (const row of app.findRecordsByFilter("device_calendar_reminders", "item = {:item}", "", 0, 0, values)) app.delete(row)
  markFutureRemindersForDeletion(app, "item_id = {:item}", values)
  for (const row of app.findRecordsByFilter("calendar_reminders", "item_id = {:item} && retired = false", "", 0, 0, values)) {
    row.set("due_at", 1)
    row.set("next_attempt", 0)
    app.save(row)
  }
}

function syncMemberReminders(app, user, group = "") {
  const { calendarTarget } = require(`${__hooks}/lib/calendarReminders.js`)
  if (!calendarTarget(app, user)) return
  const inGroup = group ? " && item.group = {:group}" : ""
  const dates = app.findRecordsByFilter(DATES,
    'due_at > {:now} && item.list = "todo" && item.group.memberships_via_group.user ?= {:user}' + inGroup,
    "due_at,id", 0, 0, { now: Date.now(), user, group })
  for (const date of dates) {
    const item = app.findRecordById("items", date.getString("item"))
    deliver(app, user, item, {
      dueAt: date.getInt("due_at"), taskKey: date.getString("task_key"), summary: date.getString("summary"),
    })
  }
}

module.exports = { sharedGroup, groupDate, scheduledGroupItem, saveGroupReminder, editGroupReminder, syncMemberReminders }
