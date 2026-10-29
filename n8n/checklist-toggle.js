// Нажатие на кнопку списка: отметить пункт, убрать отмеченные или завершить список.
// Состояние берётся из памяти workflow; render() и keyboard() — как в «Собрать чек-лист».
const TITLES = { shopping: '🛒 <b>Покупки</b>', todo: '📝 <b>Дела</b>' };

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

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

const r = $('Router').first().json;
const edit = (method, body) => [{ json: { method, body: { chat_id: r.chat_id, message_id: r.message_id, ...body } } }];

const chat = $getWorkflowStaticData('global').chats?.[r.chat_id];
const type = chat && ['shopping', 'todo'].find((t) => chat[t]?.message_id === r.message_id);

if (!type) {
  // Списка нет в памяти (отправлен до обновления): работаем только с кнопками сообщения.
  const before = JSON.stringify(r.keyboard);
  let keyboard = r.keyboard;
  if (r.data.startsWith('t|')) {
    keyboard = keyboard.map((row) => row.map((b) => {
      if (b.callback_data !== r.data) return b;
      const text = b.text.startsWith('✅') ? b.text.replace(/^✅/, '⬜') : b.text.replace(/^⬜/, '✅');
      return { ...b, text };
    }));
  } else if (r.data === 'clear') {
    keyboard = keyboard.filter((row) => !row[0].text.startsWith('✅'));
    keyboard = keyboard.filter((row, i) => {
      if (row[0].callback_data !== 'noop') return true;
      const next = keyboard[i + 1]?.[0]?.callback_data;
      return next && next !== 'noop' && next !== 'clear';
    });
  } else if (r.data === 'finish') {
    keyboard = [];
  }
  // без изменений Telegram ответил бы «message is not modified»
  if (JSON.stringify(keyboard) === before) return [];
  return edit('editMessageReplyMarkup', { reply_markup: { inline_keyboard: keyboard } });
}

const list = chat[type];
if (r.data.startsWith('t|')) {
  const item = list.items.find((i) => `t|${i.id}` === r.data);
  if (!item) return [];
  item.done = !item.done;
} else if (r.data === 'clear') {
  if (!list.items.some((i) => i.done)) return [];
  list.items = list.items.filter((i) => !i.done);
  if (!list.items.length) {
    delete chat[type];
    return edit('editMessageText', { parse_mode: 'HTML', text: `${TITLES[type]} · всё готово ✅`, reply_markup: { inline_keyboard: [] } });
  }
} else if (r.data === 'finish') {
  delete chat[type];
  const lines = list.items.map((i) => `${i.done ? '✅' : '⬜'} ${esc(i.text)}`).join('\n');
  return edit('editMessageText', { parse_mode: 'HTML', text: `${TITLES[type]} · завершён ✔️\n\n${lines}`, reply_markup: { inline_keyboard: [] } });
} else {
  return []; // заголовок категории
}

return edit('editMessageText', { parse_mode: 'HTML', text: render(type, list), reply_markup: { inline_keyboard: keyboard(type, list.items) } });
