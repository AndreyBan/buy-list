const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'сред[ау]', 'четверг', 'пятниц[ау]', 'суббот[ау]'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const NUMBERS = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять',
  'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const ORDINALS = ['', 'первого', 'второго', 'третьего', 'четвертого', 'пятого', 'шестого', 'седьмого', 'восьмого', 'девятого',
  'десятого', 'одиннадцатого', 'двенадцатого', 'тринадцатого', 'четырнадцатого', 'пятнадцатого', 'шестнадцатого',
  'семнадцатого', 'восемнадцатого', 'девятнадцатого', 'двадцатого'];
ORDINALS.push(...ORDINALS.slice(1, 10).map((unit) => `двадцать ${unit}`), 'тридцатого', 'тридцать первого');
const word = (pattern) => new RegExp(`(?:^|[^\\p{L}\\d])(${pattern})(?=$|[^\\p{L}\\d])`, 'iu');
const fold = (text) => text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pad = (value) => String(value).padStart(2, '0');

function isQuotedDate(text, phrase) {
  const source = fold(text);
  const matches = source.matchAll(new RegExp(word(quote(phrase)).source, 'giu'));
  for (const match of matches) {
    const end = match.index + match[0].length;
    const before = source.slice(0, end - match[1].length);
    const after = source.slice(end);
    if (!/(?:^|[^\p{L}])(?:или|либо) $/u.test(before) && !/^ (?:или|либо)(?=$|[^\p{L}])/u.test(after)) return true;
  }
  return false;
}

function dayStamp(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const stamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date ? stamp : NaN;
}

function dayCount(text) {
  if (/^\d+$/.test(text)) return Number(text);
  const number = NUMBERS.indexOf(text);
  if (number >= 0) return number;
  const [ten, one, extra] = text.split(' ');
  const tens = TENS.indexOf(ten);
  const unit = one ? NUMBERS.indexOf(one) : 0;
  return tens >= 0 && unit >= 0 && unit < 10 && !extra ? 10 * (tens + 2) + unit : NaN;
}

function calendarDay(phrase, today, modelDay) {
  const iso = word('\\d{4}-\\d{2}-\\d{2}').exec(phrase);
  if (iso) return dayStamp(iso[1]);
  const numeric = word('(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{2}|\\d{4}))?').exec(phrase);
  const named = word(`(\\d{1,2}|${ORDINALS.slice(1).join('|')})(?:-го)? (${MONTHS.join('|')})(?: (\\d{4}))?`).exec(phrase);
  if (!numeric && !named) return NaN;
  const month = numeric ? Number(numeric[3]) : MONTHS.indexOf(named[3].toLowerCase()) + 1;
  const dayText = (numeric || named)[2];
  const day = /^\d+$/.test(dayText) ? Number(dayText) : ORDINALS.indexOf(dayText);
  const explicitYear = (numeric || named)[4];
  const modelYear = named && word('года').test(phrase) && new Date(modelDay).getUTCFullYear();
  if (explicitYear || modelYear) {
    const year = explicitYear?.length === 2 ? `20${explicitYear}` : explicitYear || modelYear;
    return dayStamp(`${year}-${pad(month)}-${pad(day)}`);
  }
  if (!Number.isFinite(dayStamp(`2000-${pad(month)}-${pad(day)}`))) return NaN;
  const year = new Date(today).getUTCFullYear();
  for (let y = year; y <= year + 8; y++) {
    const candidate = dayStamp(`${y}-${pad(month)}-${pad(day)}`);
    if (candidate >= today) return candidate;
  }
  return NaN;
}

module.exports = { WEEKDAYS, MONTHS, NUMBERS, TENS, ORDINALS, word, fold, pad, dayStamp, dayCount, calendarDay };
