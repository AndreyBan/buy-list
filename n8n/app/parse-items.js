// Ответ модели → {ok, items:[{text, qty, list, category}]}. ok=false, если JSON не нашёлся.
// Модель отвечает в ```json-обёртке или без неё, иногда с пояснением вокруг.
const CATEGORIES = /*CATEGORIES*/[];

const content = $input.first().json.choices?.[0]?.message?.content;

/*REMINDER_DATE_HELPERS*/

function normalizeReminder(raw, { text, referenceDate }) {
  const phrase = typeof raw?.phrase === 'string' ? raw.phrase.trim() : '';
  const spoken = fold(phrase);
  if (!phrase || phrase.length > 200 || !isQuotedDate(text, spoken) || word('или|либо').test(spoken)) return null;
  const stamp = dayStamp(raw.date);
  const today = dayStamp(referenceDate);
  const clock = word('(\\d{1,2}):(\\d{2})').exec(spoken);
  const hasSpokenTime = word(`в (?:\\d{1,2}|${[...NUMBERS, ...TENS].join('|')}|час|пол\\p{L}+)|полдень|полночь`).test(spoken);
  const time = clock ? `${pad(clock[2])}:${clock[3]}` : hasSpokenTime && raw.time ? raw.time : '09:00';
  if (!Number.isFinite(stamp) || !Number.isFinite(today) || typeof time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || (raw.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time))) return null;

  const relative = word('сегодня|завтра|послезавтра').exec(spoken);
  const afterDays = word('через ([\\p{L}\\d ]+?) (?:день|дня|дней)').exec(spoken);
  const weekday = WEEKDAYS.findIndex((name) => word(name).test(spoken));
  const day = 86400000;
  let resolved;
  if (relative) resolved = today + day * ['сегодня', 'завтра', 'послезавтра'].indexOf(relative[1]);
  else if (afterDays) resolved = today + day * dayCount(afterDays[2]);
  else if (weekday !== -1) {
    const delta = (weekday - new Date(today).getUTCDay() + 7) % 7;
    resolved = word('следующ\\p{L}*|эт\\p{L}*').test(spoken) && new Date(stamp).getUTCDay() === weekday ? stamp : today + day * delta;
  } else {
    resolved = calendarDay(spoken, today, stamp);
  }
  if (!Number.isFinite(resolved) || resolved < today || resolved > dayStamp('9999-12-31')) return null;
  return { date: new Date(resolved).toISOString().slice(0, 10), time, phrase };
}

function extract(raw) {
  if (typeof raw !== 'string') return null;
  const candidates = [raw.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) candidates.push(fenced[1].trim());
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a !== -1 && b > a) candidates.push(raw.slice(a, b + 1));
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (v && Array.isArray(v.items)) return v.items;
    } catch (e) {
      // следующий вариант
    }
  }
  return null;
}

const raw = extract(content);
if (!raw) return [{ json: { ok: false, items: [] } }];

const items = [];
for (const r of raw) {
  const text = typeof r?.text === 'string' ? r.text.trim() : '';
  if (!text) continue;
  const list = r.list === 'todo' ? 'todo' : 'shopping';
  const qty = r.qty == null ? '' : String(r.qty).trim();
  const category = list === 'todo' ? '' : CATEGORIES.includes(r.category) ? r.category : 'Другое';
  const item = { text, qty, list, category };
  if (list === 'todo' && r.reminder) {
    const context = $(/*VOICE_CONTEXT*/'').first().json;
    const reminder = normalizeReminder(r.reminder, context);
    if (reminder) {
      item.reminder = reminder;
      if (!word(quote(fold(reminder.phrase))).test(fold(text))) item.text += ` ${reminder.phrase}`;
    }
  }
  items.push(item);
}
return [{ json: { ok: true, items } }];
