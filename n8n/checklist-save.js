// Записывает списки в память workflow после успешной отправки и готовит правку
// прошлого сообщения со списком: «обновлён ⬇️» или итог закрытого списка.
const state = $getWorkflowStaticData('global');
state.chats ??= {};
const plans = $('Собрать чек-лист').all();

const out = [];
$input.all().forEach((res, i) => {
  const plan = plans[i]?.json;
  const message_id = res.json.result?.message_id;
  if (!plan?.type || !message_id) return;

  const chat = (state.chats[plan.chat_id] ??= {});
  if (plan.action === 'close') delete chat[plan.type];
  else chat[plan.type] = { ...plan.list, message_id };

  if (plan.old_message_id && plan.old_message_id !== message_id) {
    out.push({ json: { chat_id: plan.chat_id, message_id: plan.old_message_id, text: plan.old_text } });
  }
});
return out;
