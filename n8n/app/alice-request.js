// Навык Алисы: решаем, что это — код привязки, проверка связи, пункты или чужой запрос.
// Необязательно: id навыка из консоли Яндекс Диалогов, чтобы чужие запросы отбрасывались.
const SKILL_ID = '01323302-c76b-4e82-acc2-613512670db4';

const NUMBER_WORDS = {
  ноль: 0, один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4,
  пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
  одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14,
  пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60,
  семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500,
  шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
  тысяча: 1000, тысячи: 1000,
};

function spokenNumber(tokens) {
  let total = 0;
  let part = 0;
  for (const token of tokens) {
    const value = NUMBER_WORDS[token];
    if (value === 1000) {
      total += (part || 1) * 1000;
      part = 0;
    } else {
      part += value;
    }
  }
  return total + part;
}

function pairingCode(text) {
  const digits = /код\s*(\d{4})/i.exec(text);
  if (digits) return digits[1];
  const words = /код\s+([а-яё\s-]+)/i.exec(text);
  if (!words) return null;
  const tokens = [];
  for (const token of words[1].toLowerCase().replace(/-/g, ' ').trim().split(/\s+/)) {
    if (!(token in NUMBER_WORDS)) break;
    tokens.push(token);
  }
  if (!tokens.length) return null;
  if (tokens.every((token) => NUMBER_WORDS[token] < 10)) {
    return tokens.map((token) => NUMBER_WORDS[token]).join('').slice(0, 4).padStart(4, '0');
  }
  let rest = tokens;
  while (rest.length > 1 && rest[0] === 'ноль') rest = rest.slice(1);
  let value;
  if (tokens[0] === 'ноль' && rest.length >= 3 && NUMBER_WORDS[rest[0]] < 10 && rest.slice(1).some((token) => NUMBER_WORDS[token] >= 10)) {
    value = NUMBER_WORDS[rest[0]] * 100 + spokenNumber(rest.slice(1));
  } else {
    value = spokenNumber(rest);
  }
  return value <= 9999 ? String(value).padStart(4, '0') : null;
}

const req = $input.first().json.body ?? {};
const version = req.version ?? '1.0';
const session = req.session ?? {};
const utterance = (req.request?.original_utterance ?? '').trim();
const base = {
  yandexUserId: session.user?.user_id ?? session.user_id ?? '',
  applicationId: session.application?.application_id ?? '',
  opId: session.session_id ? `${session.session_id}:${session.message_id}` : '',
  version,
};

if (SKILL_ID && session.skill_id !== SKILL_ID) {
  return [{ json: { kind: 'deny', ...base } }];
}
const code = pairingCode(utterance);
if (code) return [{ json: { kind: 'pair', code, ...base } }];
if (!utterance || utterance.toLowerCase() === 'ping') {
  return [{ json: { kind: 'ping', ...base } }];
}
return [{ json: { kind: 'items', utterance, spokenAt: Date.now(), ...base } }];
