// Выполняет голосовые команды («закрой список покупок», «убери отмеченное»),
// затем сливает новые пункты с активными списками чата (покупки и дела — отдельно)
// и готовит сообщения. Списки хранятся в памяти workflow (static data):
// читает их этот узел, записывает узел «Запомнить список» после отправки.
// Память сохраняется только в опубликованном режиме, не при Execute workflow.
// render() и keyboard() продублированы в узле «Отметить пункт» — меняй оба.
const CATEGORIES = ['Овощи и фрукты', 'Молочное и яйца', 'Мясо и рыба', 'Хлеб и выпечка', 'Бакалея', 'Напитки', 'Замороженное', 'Сладкое и снеки', 'Бытовая химия', 'Гигиена', 'Аптека', 'Для дома', 'Другое'];
const TYPES = ['shopping', 'todo'];
const TITLES = { shopping: '🛒 <b>Покупки</b>', todo: '📝 <b>Дела</b>' };
const NAMES = { shopping: 'Список покупок', todo: 'Список дел' };

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const key = (s) => String(s).toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function render(type, list) {
  const left = list.items.filter((i) => !i.done).length;
  let text = `${TITLES[type]} · осталось ${left} из ${list.items.length}`;
  if (list.added?.length) text += `\n\n<i>➕ ${esc(list.added.join(', ').slice(0, 600))}</i>`;
  else if (list.note) text += `\n\n<i>${esc(list.note)}</i>`;
  else text += '\n\n<i>Всё это уже есть в списке</i>';
  return text + '\n\nНажми на пункт, чтобы отметить.';
}

function keyboard(type, items) {
  const rows = [];
  let category = null;
  for (const it of items) {
    if (type === 'shopping' && it.category !== category) {
      rows.push([{ text: `— ${it.category} —`, callback_data: 'noop' }]);
      category = it.category;
    }
    rows.push([{ text: `${it.done ? '✅' : '⬜'} ${it.text}`, callback_data: `t|${it.id}` }]);
  }
  rows.push([
    { text: '🧹 Убрать отмеченные', callback_data: 'clear' },
    { text: '✔️ Завершить', callback_data: 'finish' },
  ]);
  return rows;
}

// итог закрытого списка: остаётся в прошлом сообщении вместо кнопок
function summary(type, list, status) {
  const lines = list.items.map((i) => `${i.done ? '✅' : '⬜'} ${esc(i.text)}`).join('\n');
  return `${TITLES[type]} · ${status}${lines ? `\n\n${lines}` : ''}`;
}

const { chat_id, text: source } = $('Input').first().json;
// рабочая копия: память меняет только «Запомнить список», после успешной отправки
const active = JSON.parse(JSON.stringify($getWorkflowStaticData('global').chats?.[chat_id] ?? {}));
const reply = (text) => ({ json: { chat_id, body: { chat_id, parse_mode: 'HTML', text } } });

let raw = $input.first().json.choices?.[0]?.message?.content ?? '';
raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();

let parsed;
try {
  parsed = JSON.parse(raw);
} catch (e) {
  return [reply(`😕 Не смог разобрать список.\n\n<b>Распознал:</b> ${esc(source)}\n\n<b>Ответ модели:</b> ${esc(raw.slice(0, 2500))}`)];
}

const commands = (parsed.commands ?? []).filter((c) => c && ['finish', 'clear'].includes(c.action));
const incoming = (parsed.items ?? []).filter((it) => it?.text);
if (!incoming.length && !commands.length) {
  return [reply(`🤔 Не нашёл в сообщении пунктов.\n\n<i>🎙 ${esc(source.slice(0, 500))}</i>`)];
}

const out = [];
const close = (type, list, status, confirm) => out.push({ json: {
  chat_id,
  type,
  action: 'close',
  old_message_id: list.message_id,
  old_text: summary(type, list, status),
  body: { chat_id, parse_mode: 'HTML', text: confirm },
} });
// списки, которые после команды нужно переотправить без новых пунктов
const resend = new Set();

for (const c of commands) {
  let type = TYPES.includes(c.list) ? c.list : null;
  if (!type) {
    // список не назван: если открыт один — он и есть, иначе переспросим
    const open = TYPES.filter((t) => active[t]);
    if (open.length !== 1) {
      out.push(reply(open.length
        ? '🤔 Какой список: покупки или дела? Скажи, например, «закрой список покупок».'
        : '🤷 Открытых списков нет.'));
      continue;
    }
    type = open[0];
  }

  const list = active[type];
  if (!list) {
    out.push(reply(`🤷 ${NAMES[type]} уже закрыт.`));
    continue;
  }

  if (c.action === 'finish') {
    close(type, list, 'завершён ✔️', `✔️ ${NAMES[type]} завершён.`);
    delete active[type];
    continue;
  }

  // clear
  const left = list.items.filter((i) => !i.done);
  if (left.length === list.items.length) {
    out.push(reply(`🤷 ${NAMES[type]}: отмеченных пунктов нет, убирать нечего.`));
  } else if (!left.length) {
    close(type, list, 'всё готово ✅', `🧹 ${NAMES[type]}: всё отмеченное убрано, список закрыт.`);
    delete active[type];
  } else {
    list.items = left;
    list.added = [];
    list.note = '🧹 Отмеченное убрано';
    resend.add(type);
  }
}

const listOf = (it) => (it.list === 'todo' || it.category === 'Дела' ? 'todo' : 'shopping');

for (const type of TYPES) {
  const add = incoming.filter((it) => listOf(it) === type);
  if (!add.length && !resend.has(type)) continue;

  const prev = active[type];
  const list = prev ?? { seq: 0, items: [] };
  const old_message_id = prev?.message_id ?? null;
  delete list.message_id;

  if (add.length) {
    list.added = [];
    delete list.note;
  }
  for (const it of add) {
    const text = String(it.text).trim().slice(0, 60);
    const same = list.items.find((x) => key(x.text) === key(text));
    if (same) {
      // уже в списке; если был отмечен — нужен снова
      if (same.done) {
        same.done = false;
        list.added.push(same.text);
      }
      continue;
    }
    const category = type === 'shopping' ? (CATEGORIES.includes(it.category) ? it.category : 'Другое') : null;
    list.items.push({ id: ++list.seq, text, category, done: false });
    list.added.push(text);
  }
  if (type === 'shopping') {
    list.items.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
  }

  out.push({ json: {
    chat_id,
    type,
    action: 'list',
    old_message_id,
    old_text: type === 'shopping' ? '🛒 Список покупок обновлён ⬇️' : '📝 Список дел обновлён ⬇️',
    list,
    body: { chat_id, parse_mode: 'HTML', text: render(type, list), reply_markup: { inline_keyboard: keyboard(type, list.items) } },
  } });
}
return out;
