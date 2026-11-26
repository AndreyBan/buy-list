// A handwritten item is already a single task. Recognize explicit dates without sending its text to n8n.
function typedReminder(text, created, now, previous) {
  const { WEEKDAYS, MONTHS, NUMBERS, TENS, ORDINALS, word, fold, pad, dayStamp, dayCount, calendarDay } =
    require(`${__hooks}/lib/reminderDates.js`)
  const { parseReminder } = require(`${__hooks}/lib/calendarReminders.js`)
  const day = 24 * 60 * 60 * 1000
  const entered = typeof created === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(created)
    ? Date.parse(created.replace(" ", "T")) : NaN
  const reference = Number.isFinite(entered) && entered > 0 && entered <= now ? entered : now
  const today = dayStamp(new Date(reference + 3 * 60 * 60 * 1000).toISOString().slice(0, 10))

  const counts = `(?:\\d+|${NUMBERS.join("|")}|(?:${TENS.join("|")})(?:\\s+(?:${NUMBERS.slice(1, 10).join("|")}))?)`
  const relative = "сегодня|завтра|послезавтра"
  const afterDays = `через\\s+${counts}\\s+(?:день|дня|дней)`
  const weekday = `(?:(?:эту|этот|следующую|следующий|следующее)\\s+)?(?:${WEEKDAYS.join("|")})`
  const named = `(?:\\d{1,2}|${ORDINALS.slice(1).join("|")})(?:-го)?\\s+(?:${MONTHS.join("|")})(?:\\s+\\d{4}(?:\\s+года)?)?`
  const numeric = "\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{2}(?:[./](?:\\d{4}|\\d{2}))?(?![./]\\d)"
  const matches = (pattern, source = text) => Array.from(source.matchAll(new RegExp(word(pattern).source, "giu")), (match) => {
    const end = match.index + match[0].length
    return { phrase: match[1], start: end - match[1].length, end }
  })
  const dottedClock = "в\\s+\\d{1,2}\\.\\d{1,2}"
  const isDottedClock = new RegExp(`^${dottedClock}$`, "iu")
  const datesIn = (source) => {
    const dates = matches(`(?:(?:на|до|к|в|во)\\s+)?(?:${relative}|${afterDays}|${weekday}|${named}|${numeric})`, source)
      .filter(({ phrase, start }) => {
        // A component of a dotted version number is not a date.
        if (/\d[./]$/.test(source.slice(0, start))) return false
        return !/^\d.*[./]/.test(phrase) || !/(?:верси[яию]|релиз|вер\.)\s*$/iu.test(source.slice(0, start))
      })
    // With a separate date, “в 17.05” supplies the time. Keep alternative dates ambiguous.
    if (dates.length !== 2) return dates
    const between = source.slice(dates[0].end, dates[1].start)
    if (word("или|либо").test(between) || /^\s*,?\s*и\s*$/iu.test(between)) return dates
    return dates.filter(({ phrase }) => !isDottedClock.test(phrase))
  }
  const dates = datesIn(text)
  if (dates.length !== 1) return null
  const datePhrase = dates[0]

  const timeOfDay = "утра|дня|вечера|ночи"
  const numericClock = `(?:(?:в|на)\\s+)?\\d{1,2}:\\d{1,2}|${dottedClock}(?![./]\\d)`
  const clocks = matches(`(?:${numericClock})(?:\\s+(?:${timeOfDay}))?|в\\s+\\d{1,2}(?:\\s+час(?:а|ов)?)?(?:\\s+(?:${timeOfDay}))?(?![./:\\d-])|(?:в\\s+)?(?:полдень|полночь)`)
    .filter(({ start, end }) => end <= datePhrase.start || start >= datePhrase.end)
  if (clocks.length > 1) return null
  const clock = clocks[0]
  let time = "09:00"
  if (clock) {
    const spoken = fold(clock.phrase).replace(".", ":")
    const parts = /(\d{1,2})(?::(\d{2}))?(?![\d:])/.exec(spoken)
    if (word("полдень").test(spoken)) time = "12:00"
    else if (word("полночь").test(spoken)) time = "00:00"
    else if (parts && (!spoken.includes(":") || parts[2])) {
      let hour = Number(parts[1])
      if (hour > 0 && hour <= 12) {
        if (word("дня|вечера").test(spoken)) hour = hour % 12 + 12
        else if (word("утра|ночи").test(spoken)) hour %= 12
      }
      time = `${pad(hour)}:${parts[2] || "00"}`
    } else return null
  }

  const spokenDate = fold(datePhrase.phrase)
  const relativeDate = word(relative).exec(spokenDate)
  const amount = word("через ([\\p{L}\\d ]+) (?:день|дня|дней)").exec(spokenDate)
  const weekdayNumber = WEEKDAYS.findIndex((name) => word(name).test(spokenDate))
  const previousDates = previous ? datesIn(previous.text) : []
  let stamp
  if (previousDates.length === 1 && fold(previousDates[0].phrase) === spokenDate) {
    stamp = dayStamp(new Date(previous.dueAt + 3 * 60 * 60 * 1000).toISOString().slice(0, 10))
  } else if (relativeDate) stamp = today + day * ["сегодня", "завтра", "послезавтра"].indexOf(relativeDate[1])
  else if (amount) stamp = today + day * dayCount(amount[2])
  else if (weekdayNumber >= 0) {
    const delta = (weekdayNumber - new Date(today).getUTCDay() + 7) % 7
    stamp = today + day * (delta || (word("следующ\\p{L}*").test(spokenDate) ? 7 : 0))
  } else stamp = calendarDay(spokenDate, today, NaN)
  if (!Number.isFinite(stamp) || stamp < today || stamp > dayStamp("9999-12-31")) return null

  const title = clock ? `${text.slice(0, clock.start)} ${text.slice(clock.end)}` : text
  return parseReminder(title, { date: new Date(stamp).toISOString().slice(0, 10), time, phrase: datePhrase.phrase }, now)
}

module.exports = { typedReminder }
