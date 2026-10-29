// Собирает buy-list-workflow.json: вставляет код узлов из *.js рядом и промпт.
// Запуск: node n8n/build.js
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const file = path.join(dir, 'buy-list-workflow.json');
const wf = JSON.parse(fs.readFileSync(file, 'utf8'));
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trimEnd();

const node = (name) => {
  const n = wf.nodes.find((x) => x.name === name);
  if (!n) throw new Error(`нет узла «${name}»`);
  return n;
};
const upsert = (def) => {
  const i = wf.nodes.findIndex((x) => x.name === def.name);
  if (i === -1) wf.nodes.push(def);
  else wf.nodes[i] = { ...def, id: wf.nodes[i].id };
};
const link = (from, to) => ({ main: [[{ node: to, type: 'main', index: 0 }]] });

// код узлов
node('Router').parameters.jsCode = read('router.js');
node('Собрать чек-лист').parameters.jsCode = read('checklist-build.js');
node('Отметить пункт').parameters.jsCode = read('checklist-toggle.js');

// промпт: у каждого пункта свой список, покупки и дела живут отдельно
const PROMPT = `Ты превращаешь надиктованный текст в пункты чек-листа.

1. Разбей текст на отдельные пункты. Исправь ошибки распознавания речи, убери слова-паразиты и вводные («так», «ещё», «не забыть», «надо купить»). Объедини дубли.
2. Количество и уточнения оставь в пункте: «Молоко 2 л», «Яйца 10 шт», «Позвонить маме вечером». Пункт начинай с заглавной буквы.
3. Для каждого пункта укажи list: "shopping" — если это нужно купить, "todo" — если это нужно сделать.
4. Для покупок укажи category из списка: Овощи и фрукты, Молочное и яйца, Мясо и рыба, Хлеб и выпечка, Бакалея, Напитки, Замороженное, Сладкое и снеки, Бытовая химия, Гигиена, Аптека, Для дома, Другое. Для дел category = "Дела".
5. Команды. Если человек явно просит что-то сделать со списком целиком, добавь команду в commands, а не в items:
   - «закрой / заверши / удали / очисти список», «список готов», «всё купил», «всё сделал», «начни новый список» → action "finish";
   - «убери отмеченное / купленное / сделанное / вычеркнутое» → action "clear".
   У команды укажи list: "shopping" — если речь о покупках, продуктах, магазине; "todo" — если о делах, задачах; null — если список не назван.
   Слова внутри пунктов — не команды: «Очиститель для плиты», «Средство для очистки труб», «Удалить зуб» — это пункты.

Ответь ТОЛЬКО JSON без пояснений и без markdown. Если команд или пунктов нет — пустой массив:
{"commands":[{"action":"finish","list":"shopping"}],"items":[{"text":"...","list":"shopping","category":"..."}]}`;
node('Разобрать список (RouterAI)').parameters.jsonBody = `={{ JSON.stringify({
  model: '~deepseek/deepseek-v4-flash-latest',
  temperature: 0,
  messages: [
    { role: 'system', content: ${JSON.stringify(PROMPT)} },
    { role: 'user', content: $json.text }
  ]
}) }}`;

// Алиса отвечает до разбора, поэтому ответ должен подходить и для пунктов, и для команд
const alice = node('Разобрать запрос Алисы').parameters;
alice.jsCode = alice.jsCode.replace("'Записала. Чек-лист пришлю в Телеграм.'", "'Принято. Ответ пришлю в Телеграм.'");

// после отправки: запомнить список и пометить прошлое сообщение
upsert({
  parameters: { jsCode: read('checklist-save.js') },
  id: 'a1000000-0000-4000-8000-000000000019',
  name: 'Запомнить список',
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position: [2220, 300],
});
upsert({
  parameters: {
    resource: 'message',
    operation: 'editMessageText',
    messageType: 'message',
    chatId: '={{ $json.chat_id }}',
    messageId: '={{ $json.message_id }}',
    replyMarkup: 'none',
    text: '={{ $json.text }}',
    // итог закрытого списка размечен <b>, имена пунктов экранированы
    additionalFields: { parse_mode: 'HTML' },
  },
  id: 'a1000000-0000-4000-8000-000000000020',
  name: 'Пометить старый',
  type: 'n8n-nodes-base.telegram',
  typeVersion: 1.2,
  position: [2440, 300],
  webhookId: 'b1000000-0000-4000-8000-000000000020',
  // старое сообщение могли удалить — это не повод ронять запуск
  onError: 'continueRegularOutput',
  credentials: { telegramApi: { id: '', name: 'Telegram Bot' } },
});

// нажатия: метод зависит от действия (отметка, очистка, завершение)
node('Обновить кнопки').parameters.url = '=https://api.telegram.org/botYOUR_BOT_TOKEN/{{ $json.method }}';

wf.connections['Отправить чек-лист'] = link('Отправить чек-лист', 'Запомнить список');
wf.connections['Запомнить список'] = link('Запомнить список', 'Пометить старый');

fs.writeFileSync(file, JSON.stringify(wf, null, 2) + '\n');
console.log(`собрано: ${wf.nodes.length} узлов`);
