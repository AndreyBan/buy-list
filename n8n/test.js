// Прогоняет код узлов из buy-list-workflow.json на сценарии с общей памятью workflow.
// Запуск: node n8n/test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const wf = JSON.parse(fs.readFileSync(path.join(__dirname, 'buy-list-workflow.json'), 'utf8'));
const code = (name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;

const staticData = {};
const items = (arr) => arr.map((json) => ({ json }));
// запускает Code-узел: input — его вход, nodes — выходы других узлов по имени
function run(name, input, nodes = {}) {
  const $ = (n) => {
    if (!(n in nodes)) throw new Error(`Referenced node is unexecuted: ${n}`);
    return { first: () => ({ json: nodes[n][0] }), all: () => items(nodes[n]) };
  };
  const $input = { first: () => ({ json: input[0] }), all: () => items(input) };
  const fn = new Function('$input', '$', '$getWorkflowStaticData', code(name));
  return fn($input, $, () => staticData).map((i) => i.json);
}

const CHAT = -100500;
const llm = (list, commands = []) => [{ choices: [{ message: { content: '```json\n' + JSON.stringify({ commands, items: list }) + '\n```' } }] }];

// render() и keyboard() продублированы в двух узлах — они не должны разъехаться
const fnBody = (src, name) => {
  const i = src.indexOf(`function ${name}`);
  return src.slice(i, src.indexOf('\n}\n', i));
};
for (const name of ['render', 'keyboard']) {
  assert.strictEqual(fnBody(code('Собрать чек-лист'), name), fnBody(code('Отметить пункт'), name), `${name}() отличается в узлах`);
}
let nextMessageId = 100;

// голосовое → разбор → отправка → «Запомнить список»; возвращает отправленные и пометки старых
function say(text, parsed, commands) {
  const Input = [{ chat_id: CHAT, text }];
  const plans = run('Собрать чек-лист', llm(parsed, commands), { Input });
  const sent = plans.map(() => ({ ok: true, result: { message_id: nextMessageId++ } }));
  const marks = run('Запомнить список', sent, { 'Собрать чек-лист': plans });
  return { plans, sent: sent.map((s) => s.result.message_id), marks };
}
function press(message_id, data, keyboard = []) {
  const Router = [{ kind: 'callback', chat_id: CHAT, message_id, callback_id: 'q', data, keyboard }];
  return run('Отметить пункт', [{}], { Router });
}
const buttons = (plan) => plan.body.reply_markup.inline_keyboard.flat().map((b) => b.text);
const active = () => staticData.chats[CHAT];

// 1. смешанное голосовое: два отдельных списка, старых нет
let r = say('молоко хлеб и позвонить маме', [
  { text: 'Молоко 2 л', list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Хлеб', list: 'shopping', category: 'Хлеб и выпечка' },
  { text: 'Позвонить маме', list: 'todo', category: 'Дела' },
]);
assert.deepStrictEqual(r.plans.map((p) => p.type), ['shopping', 'todo']);
assert.deepStrictEqual(r.marks, []);
const [shop1, todo1] = r.sent;
assert.strictEqual(active().shopping.message_id, shop1);
assert.deepStrictEqual(buttons(r.plans[0]), ['— Молочное и яйца —', '⬜ Молоко 2 л', '— Хлеб и выпечка —', '⬜ Хлеб', '🧹 Убрать отмеченные', '✔️ Завершить']);
console.log('✓ смешанное голосовое → два списка');

// 2. отметить молоко и дело
let e = press(shop1, 't|1');
assert.strictEqual(e[0].method, 'editMessageText');
assert.ok(e[0].body.text.includes('осталось 1 из 2'));
assert.strictEqual(active().shopping.items[0].done, true);
press(todo1, 't|1');
console.log('✓ отметка пишется в память');

// 3. добавить к покупкам: новое сообщение, отметка сохраняется, старое помечается
r = say('ещё яйца и кефир', [
  { text: 'Яйца 10 шт', list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Кефир', list: 'shopping', category: 'Молочное и яйца' },
]);
assert.strictEqual(r.plans.length, 1, 'дела не трогаем');
const shop2 = r.sent[0];
assert.deepStrictEqual(r.marks, [{ chat_id: CHAT, message_id: shop1, text: '🛒 Список покупок обновлён ⬇️' }]);
assert.deepStrictEqual(buttons(r.plans[0]).slice(0, 6), ['— Молочное и яйца —', '✅ Молоко 2 л', '⬜ Яйца 10 шт', '⬜ Кефир', '— Хлеб и выпечка —', '⬜ Хлеб']);
assert.ok(r.plans[0].body.text.includes('➕ Яйца 10 шт, Кефир'));
assert.strictEqual(active().todo.message_id, todo1, 'список дел остался прежним');
console.log('✓ добавление → новое сообщение, ✅ сохранён, старое «обновлён»');

// 4. повтор отмеченного снимает отметку, повтор неотмеченного — без дубля
r = say('молоко и хлеб', [
  { text: 'молоко 2 л', list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Хлеб', list: 'shopping', category: 'Хлеб и выпечка' },
]);
const shop3 = r.sent[0];
assert.strictEqual(active().shopping.items.length, 4);
assert.ok(buttons(r.plans[0]).includes('⬜ Молоко 2 л'));
assert.ok(r.plans[0].body.text.includes('➕ Молоко 2 л'));
console.log('✓ дубли не плодятся, повторно надиктованное снова «нужно»');

// 5. убрать отмеченные; пустой заголовок категории не нужен
// id идут в порядке добавления: молоко 1, хлеб 2, яйца 3, кефир 4
press(shop3, 't|4'); // кефир
press(shop3, 't|2'); // хлеб
e = press(shop3, 'clear');
assert.deepStrictEqual(active().shopping.items.map((i) => i.text), ['Молоко 2 л', 'Яйца 10 шт']);
assert.ok(!e[0].body.reply_markup.inline_keyboard.flat().some((b) => b.text.includes('Хлеб')));
assert.deepStrictEqual(press(shop3, 'clear'), [], 'нечего убирать — без запроса');
assert.deepStrictEqual(press(shop3, 'noop'), []);
console.log('✓ очистка отмеченных');

// 6. всё отмечено и убрано → список закрыт, следующий будет новым
press(shop3, 't|1');
press(shop3, 't|3');
e = press(shop3, 'clear');
assert.ok(e[0].body.text.includes('всё готово'));
assert.deepStrictEqual(e[0].body.reply_markup.inline_keyboard, []);
assert.strictEqual(active().shopping, undefined);
r = say('сыр', [{ text: 'Сыр', list: 'shopping', category: 'Молочное и яйца' }]);
assert.deepStrictEqual(r.marks, [], 'после очистки — новый список без пометки старого');
assert.strictEqual(active().shopping.items.length, 1);
console.log('✓ после полной очистки создаётся новый список');

// 7. «Завершить» закрывает список с итогом, следующее дело — новый список
e = press(todo1, 'finish');
assert.ok(e[0].body.text.includes('завершён') && e[0].body.text.includes('✅ Позвонить маме'));
assert.strictEqual(active().todo, undefined);
r = say('вынести мусор', [{ text: 'Вынести мусор', list: 'todo', category: 'Дела' }]);
assert.deepStrictEqual(r.marks, []);
assert.ok(!buttons(r.plans[0]).some((b) => b.startsWith('—')), 'у дел нет заголовков категорий');
console.log('✓ «Завершить» и новый список дел');

// 8. старое сообщение без памяти: работает по кнопкам, как раньше
const legacy = [[{ text: '⬜ Морковь', callback_data: 't|0' }], [{ text: '🧹 Убрать отмеченные', callback_data: 'clear' }]];
e = press(5, 't|0', legacy);
assert.strictEqual(e[0].method, 'editMessageReplyMarkup');
assert.strictEqual(e[0].body.reply_markup.inline_keyboard[0][0].text, '✅ Морковь');
console.log('✓ списки до обновления продолжают работать');

// 9. мусор от модели и пустой ответ: сообщение без изменения памяти
const before = JSON.stringify(staticData);
let p = run('Собрать чек-лист', [{ choices: [{ message: { content: 'извините' } }] }], { Input: [{ chat_id: CHAT, text: 'бла' }] });
assert.ok(p[0].body.text.includes('Не смог разобрать') && !p[0].type);
p = run('Собрать чек-лист', llm([]), { Input: [{ chat_id: CHAT, text: 'привет' }] });
assert.ok(p[0].body.text.includes('Не нашёл'));
assert.deepStrictEqual(run('Запомнить список', [{ ok: true, result: { message_id: 999 } }], { 'Собрать чек-лист': p }), []);
assert.strictEqual(JSON.stringify(staticData), before);
console.log('✓ ошибки разбора не трогают списки');

// 10. Алиса: Router не выполнялся, путь через Input работает
p = run('Собрать чек-лист', llm([{ text: 'Чай', list: 'shopping', category: 'Напитки' }]), { Input: [{ chat_id: CHAT, text: 'чай' }] });
assert.strictEqual(p[0].type, 'shopping');
console.log('✓ путь Алисы');

// --- голосовые команды ---
const reset = () => { for (const k of Object.keys(staticData)) delete staticData[k]; };
const texts = (r) => r.plans.map((p) => p.body.text);
const SHOP = (text, category = 'Другое') => ({ text, list: 'shopping', category });
const TODO = (text) => ({ text, list: 'todo', category: 'Дела' });

// 11. «закрой список покупок»: итог в прошлом сообщении, список закрыт
reset();
r = say('молоко хлеб', [SHOP('Молоко', 'Молочное и яйца'), SHOP('Хлеб', 'Хлеб и выпечка')]);
let shopMsg = r.sent[0];
press(shopMsg, 't|1');
r = say('закрой список покупок', [], [{ action: 'finish', list: 'shopping' }]);
assert.deepStrictEqual(texts(r), ['✔️ Список покупок завершён.']);
assert.strictEqual(r.marks[0].message_id, shopMsg);
assert.ok(r.marks[0].text.includes('завершён ✔️') && r.marks[0].text.includes('✅ Молоко') && r.marks[0].text.includes('⬜ Хлеб'));
assert.strictEqual(active().shopping, undefined);
console.log('✓ голосом: завершить список');

// 12. закрыть и сразу начать новый в одном сообщении
r = say('сыр', [SHOP('Сыр', 'Молочное и яйца')]);
shopMsg = r.sent[0];
r = say('закрой старый список и купи чай', [SHOP('Чай', 'Напитки')], [{ action: 'finish', list: 'shopping' }]);
assert.deepStrictEqual(r.plans.map((p) => p.action), ['close', 'list']);
assert.strictEqual(r.plans[1].old_message_id, null, 'новый список не помечает старое «обновлён»');
assert.deepStrictEqual(r.marks.map((m) => m.message_id), [shopMsg]);
assert.deepStrictEqual(active().shopping.items.map((i) => i.text), ['Чай']);
console.log('✓ закрыть и начать новый одним голосовым');

// 13. «убери купленное»: часть отмечена — список переотправляется без них
reset();
r = say('молоко хлеб сыр', [SHOP('Молоко', 'Молочное и яйца'), SHOP('Хлеб', 'Хлеб и выпечка'), SHOP('Сыр', 'Молочное и яйца')]);
shopMsg = r.sent[0];
press(shopMsg, 't|2');
r = say('убери купленное', [], [{ action: 'clear', list: 'shopping' }]);
assert.deepStrictEqual(active().shopping.items.map((i) => i.text), ['Молоко', 'Сыр']);
assert.ok(r.plans[0].body.text.includes('Отмеченное убрано'));
assert.deepStrictEqual(r.marks, [{ chat_id: CHAT, message_id: shopMsg, text: '🛒 Список покупок обновлён ⬇️' }]);
assert.ok(press(r.sent[0], 't|1')[0].body.text.includes('Отмеченное убрано'), 'заметка видна и после нажатия');
console.log('✓ голосом: убрать отмеченное');

// 14. «убери купленное», когда отмечено всё — список закрывается
shopMsg = r.sent[0];
press(shopMsg, 't|3');
r = say('убери купленное', [], [{ action: 'clear', list: 'shopping' }]);
assert.ok(texts(r)[0].includes('список закрыт'));
assert.ok(r.marks[0].text.includes('всё готово'));
assert.strictEqual(active().shopping, undefined);
console.log('✓ голосом: убрать всё отмеченное → список закрыт');

// 15. список не назван: один открыт — применяем, оба — переспрашиваем
reset();
say('позвонить маме', [TODO('Позвонить маме')]);
r = say('закрой список', [], [{ action: 'finish', list: null }]);
assert.deepStrictEqual(texts(r), ['✔️ Список дел завершён.']);
say('молоко', [SHOP('Молоко', 'Молочное и яйца')]);
say('вынести мусор', [TODO('Вынести мусор')]);
r = say('закрой список', [], [{ action: 'finish', list: null }]);
assert.ok(texts(r)[0].includes('Какой список'));
assert.ok(active().shopping && active().todo, 'ничего не закрыли');
console.log('✓ неназванный список: один открыт — применяем, оба — переспрашиваем');

// 16. нечего делать: список уже закрыт, отмеченных нет, открытых нет
r = say('убери сделанное', [], [{ action: 'clear', list: 'todo' }]);
assert.ok(texts(r)[0].includes('убирать нечего'));
say('закрой дела', [], [{ action: 'finish', list: 'todo' }]);
r = say('закрой дела', [], [{ action: 'finish', list: 'todo' }]);
assert.ok(texts(r)[0].includes('уже закрыт'));
reset();
r = say('закрой список', [], [{ action: 'finish', list: null }]);
assert.ok(texts(r)[0].includes('Открытых списков нет'));
assert.deepStrictEqual(r.marks, []);
console.log('✓ команды без цели отвечают и ничего не ломают');

console.log('\nвсе сценарии прошли');
