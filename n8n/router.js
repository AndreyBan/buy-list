// Разбирает входящее обновление Telegram и решает, что с ним делать.
// Чаты, где работает бот: твоя личка и/или общая группа (у группы id отрицательный).
// id чата бот пришлёт в ответ на /start. Пока список пустой — бот отвечает везде.
const ALLOWED_CHATS = [];

const u = $input.first().json;
const chat = u.message?.chat ?? u.callback_query?.message?.chat;
const from = u.message?.from ?? u.callback_query?.from;
if (!chat || !from || from.is_bot || (ALLOWED_CHATS.length && !ALLOWED_CHATS.includes(chat.id))) {
  return [{ json: { kind: 'ignore' } }];
}

if (u.callback_query) {
  const cq = u.callback_query;
  return [{ json: {
    kind: 'callback',
    chat_id: chat.id,
    message_id: cq.message.message_id,
    callback_id: cq.id,
    data: cq.data ?? '',
    keyboard: cq.message.reply_markup?.inline_keyboard ?? [],
  } }];
}

const m = u.message;
const audio = m.voice ?? m.audio;
if (audio) {
  return [{ json: { kind: 'voice', chat_id: chat.id, file_id: audio.file_id } }];
}
// в группе приходит как /start@имя_бота
if (m.text?.startsWith('/start')) {
  return [{ json: { kind: 'start', chat_id: chat.id, chat_type: chat.type } }];
}
if (m.text) {
  return [{ json: { kind: 'text', chat_id: chat.id, text: m.text } }];
}
return [{ json: { kind: 'ignore' } }];
