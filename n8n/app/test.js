// Прогоняет код узлов из buylist-app-workflow.json и проверяет сборку workflow.
// Запуск: node n8n/app/build.js --pb-url <url> && node n8n/app/test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { CATEGORIES, PROMPT, CATEGORY_PROMPT } = require('./prompt');

const wf = JSON.parse(fs.readFileSync(path.join(__dirname, 'buylist-app-workflow.json'), 'utf8'));
const node = (name) => {
  const n = wf.nodes.find((x) => x.name === name);
  assert.ok(n, `нет узла «${name}»`);
  return n;
};

// запускает Code-узел: input — его вход, nodes — выходы других узлов по имени
function run(name, input, nodes = {}, patch = (s) => s) {
  const $ = (n) => {
    if (!(n in nodes)) throw new Error(`Referenced node is unexecuted: ${n}`);
    return { first: () => ({ json: nodes[n][0] }), all: () => nodes[n].map((json) => ({ json })) };
  };
  const $input = { first: () => ({ json: input[0] }), all: () => input.map((json) => ({ json })) };
  const fn = new Function('$input', '$', patch(node(name).parameters.jsCode));
  return fn($input, $).map((i) => i.json);
}
const llm = (content) => [{ choices: [{ message: { content } }] }];
const wrapped = (obj) => llm('```json\n' + JSON.stringify(obj) + '\n```');

// --- список категорий в n8n совпадает с сервером ---
const serverCategories = require('../../server/pb_hooks/lib/util.js').CATEGORIES;
assert.deepStrictEqual(CATEGORIES, serverCategories, 'n8n/app/prompt.js: категории разошлись с server/pb_hooks/lib/util.js');
for (const c of CATEGORIES) assert.ok(PROMPT.includes(c) && CATEGORY_PROMPT.includes(c), `в промптах нет «${c}»`);
assert.ok(!PROMPT.includes('Команды') && !PROMPT.includes('commands'), 'в промпте не должно быть команд');
assert.ok(PROMPT.includes('Количество вынеси в поле qty'), 'в промпте нет правила про qty');
console.log('✓ категории и промпты');

// --- app-request ---
const APP = 'Разобрать запрос приложения';
const recordedAt = Date.parse('2026-11-20T22:30:00+03:00');
const receivedAt = Date.parse('2026-11-21T11:30:00+03:00');
const fixClock = (code) => code.replaceAll('Date.now()', String(receivedAt));
const appReq = (body, headers = { authorization: 'tok123' }) => run(APP, [{ headers, body }], {}, fixClock)[0];
assert.strictEqual(appReq({ groupId: 'g1', text: 'молоко' }).kind, 'bad', 'нет opId');
assert.strictEqual(appReq({ opId: 'o1', text: 'молоко' }).kind, 'bad', 'нет groupId');
assert.strictEqual(appReq({ opId: ' ', groupId: 'g1', text: 'молоко' }).kind, 'bad', 'пустой opId');
assert.strictEqual(appReq({ opId: 'o1', groupId: 'g1' }).kind, 'bad', 'ни text, ни audio');
assert.strictEqual(appReq({ opId: 'o1', groupId: 'g1', text: '  ' }).kind, 'bad', 'пустой text');
assert.strictEqual(appReq({ opId: 'o1', groupId: 'g1', text: 'молоко' }, {}).kind, 'bad', 'нет токена');
assert.strictEqual(run(APP, [{ headers: { authorization: 't' } }])[0].kind, 'bad', 'нет тела');
assert.deepStrictEqual(appReq({ opId: 'o1', groupId: 'g1', text: ' молоко 2 литра ' }), {
  kind: 'text', opId: 'o1', groupId: 'g1', text: 'молоко 2 литра', token: 'tok123', spokenAt: receivedAt,
});
const audio = appReq({ opId: 'o2', groupId: 'g1', audio: 'QUJD', format: 'webm' });
assert.deepStrictEqual(audio, { kind: 'audio', opId: 'o2', groupId: 'g1', audio: 'QUJD', format: 'webm', token: 'tok123', spokenAt: receivedAt });
const defFormat = appReq({ opId: 'o2', groupId: 'g1', audio: 'QUJD' });
assert.strictEqual(defFormat.format, 'm4a', 'формат по умолчанию — заглушка m4a (см. TODO в app-request.js)');
assert.strictEqual(appReq({ opId: 'o2', groupId: 'g1', audio: 'QUJD', format: 'a"b' }).kind, 'bad', 'формат вне [a-z0-9]');
assert.strictEqual(appReq({ opId: 'o1', groupId: 'g1', text: 'x' }, { Authorization: 'TokUp' }).token, 'TokUp');
assert.strictEqual(appReq({ opId: 'o1', groupId: 'g1', text: 'молоко', audio: 'QUJD' }).kind, 'text', 'text важнее audio');
const voice = { opId: 'offline', groupId: 'g1', audio: 'QUJD', createdAt: recordedAt };
const delayed = run(APP, [{ headers: { authorization: 'tok' }, body: voice }], {}, fixClock)[0];
assert.strictEqual(delayed.spokenAt, recordedAt);
console.log('✓ app-request');

// --- parse-items ---
const PARSE = 'Разобрать ответ модели';
const parse = (response) => run(PARSE, response)[0];
const good = { items: [
  { text: 'Молоко', qty: '2 л', list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Позвонить маме', qty: '', list: 'todo', category: 'Дела' },
] };
const expected = {
  ok: true,
  items: [
    { text: 'Молоко', qty: '2 л', list: 'shopping', category: 'Молочное и яйца' },
    { text: 'Позвонить маме', qty: '', list: 'todo', category: '' },
  ],
};
assert.deepStrictEqual(parse(wrapped(good)), expected, 'в ```json-обёртке, qty сохраняется, у дела category пустая');
assert.deepStrictEqual(parse(llm(JSON.stringify(good))), expected, 'без обёртки');
assert.deepStrictEqual(parse(llm('Вот список:\n```\n' + JSON.stringify(good) + '\n```\nГотово')), expected, 'JSON среди текста');
assert.deepStrictEqual(parse(llm('{"items":[]}')), { ok: true, items: [] }, 'пустой список — это не ошибка');
for (const junk of ['мусор', '', '{"items": "нет"}', '{"commands":[]}', '[1,2]', '{"items": [', 'null']) {
  assert.deepStrictEqual(parse(llm(junk)), { ok: false, items: [] }, `мусор «${junk}»`);
}
assert.deepStrictEqual(parse([{ error: 'нет ответа' }]), { ok: false, items: [] }, 'ответ без choices');
const odd = parse(llm(JSON.stringify({ items: [
  { text: 'Корм', list: 'shopping', category: 'Зоотовары' },
  { text: 'Гвозди', list: 'shopping' },
  { text: '  ', list: 'shopping', category: 'Бакалея' },
  { list: 'shopping', category: 'Бакалея' },
  { text: 'Яйца', qty: 10, list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Починить кран', list: 'неизвестно', category: 'Бытовая химия' },
] })));
assert.deepStrictEqual(odd.items, [
  { text: 'Корм', qty: '', list: 'shopping', category: 'Другое' },
  { text: 'Гвозди', qty: '', list: 'shopping', category: 'Другое' },
  { text: 'Яйца', qty: '10', list: 'shopping', category: 'Молочное и яйца' },
  { text: 'Починить кран', qty: '', list: 'shopping', category: 'Бытовая химия' },
], 'неизвестная категория → «Другое», пустые пункты отброшены, qty — строка, неизвестный list → shopping');
assert.ok(parse(llm('{"items":[{"text":"Хлеб","list":"shopping","category":"Хлеб и выпечка"}]}')).ok);
console.log('✓ parse-items');

// --- alice-request ---
const ALICE = 'Разобрать запрос Алисы';
const SKILL_ID = '01323302-c76b-4e82-acc2-613512670db4';
const session = { session_id: 'S1', message_id: 7, skill_id: SKILL_ID, user: { user_id: 'Y1' }, application: { application_id: 'A1' } };
const aliceReq = (utterance, extra = {}, patch = fixClock) =>
  run(ALICE, [{ body: { version: '1.0', session: { ...session, ...extra }, request: { original_utterance: utterance } } }], {}, patch)[0];
assert.deepStrictEqual(aliceReq('попроси Мой список, код 4821'), {
  kind: 'pair', code: '4821', yandexUserId: 'Y1', applicationId: 'A1', opId: 'S1:7', version: '1.0',
});
assert.strictEqual(aliceReq('Код  0042 пожалуйста').code, '0042');
assert.strictEqual(aliceReq('КОД 1234').kind, 'pair');
assert.strictEqual(aliceReq('код ноль два сорок шесть').code, '0246', 'реальный ответ Алисы: цифры и двузначное число');
assert.strictEqual(aliceReq('код ноль сто сорок один').code, '0141', 'реальный ответ Алисы: ноль и трёхзначное число');
assert.strictEqual(aliceReq('код одна тысяча восемьсот десять').code, '1810', 'реальный ответ Алисы: число целиком');
assert.strictEqual(aliceReq('код ноль ноль четыре два').code, '0042', 'по одной цифре');
assert.strictEqual(aliceReq('код четыре тысячи восемьсот двадцать один').code, '4821', 'число с тысячами');
assert.strictEqual(aliceReq('код сорок два').code, '0042', 'без ведущих нулей');
assert.strictEqual(aliceReq('код хлеб').kind, 'items', 'слова без числа — не код');
assert.strictEqual(aliceReq('код 123').kind, 'items', 'три цифры — не код');
assert.strictEqual(aliceReq('код 12345').code, '1234', 'берём первые четыре цифры подряд');
assert.strictEqual(aliceReq('').kind, 'ping');
assert.strictEqual(aliceReq('   ').kind, 'ping');
assert.strictEqual(aliceReq('Ping').kind, 'ping');
const items = aliceReq('  купить молоко и хлеб ');
assert.deepStrictEqual(items, {
  kind: 'items', utterance: 'купить молоко и хлеб', yandexUserId: 'Y1', applicationId: 'A1', opId: 'S1:7', version: '1.0', spokenAt: receivedAt,
});
assert.strictEqual(aliceReq('купить хлеб', { message_id: 8 }).opId, 'S1:8', 'opId — session_id:message_id');
assert.strictEqual(aliceReq('купить хлеб', { user: undefined, user_id: 'Y2' }).yandexUserId, 'Y2', 'устаревшее session.user_id');
assert.strictEqual(aliceReq('купить хлеб', { user: undefined, application: undefined }).yandexUserId, '');
assert.ok(node(ALICE).parameters.jsCode.includes(`const SKILL_ID = '${SKILL_ID}';`), 'SKILL_ID должна быть задана');
assert.strictEqual(aliceReq('купить хлеб').kind, 'items', 'свой skill_id');
assert.strictEqual(aliceReq('купить хлеб', { skill_id: 'чужой' }).kind, 'deny');
assert.strictEqual(aliceReq('код 4821', { skill_id: 'чужой' }).kind, 'deny', 'чужой навык не привязывает');
assert.strictEqual(aliceReq('', { skill_id: 'чужой' }).version, '1.0');
assert.strictEqual(run(ALICE, [{ body: {} }])[0].kind, 'deny', 'запрос без skill_id');
assert.strictEqual(run(ALICE, [{}])[0].kind, 'deny', 'нет тела вообще');
console.log('✓ alice-request');

// The same phrase is dated differently depending on when it was recorded or spoken.
const started = aliceReq('позвонить завтра');
const contextApp = 'Подготовить текст приложения';
const contextAlice = 'Подготовить фразу Алисы';
const appText = 'позвонить завтра, записаться в понедельник в 15:00 и купить хлеб 23 ноября';
const appContext = run(contextApp, [{ text: appText }], { [APP]: [delayed] })[0];
const aliceContext = run(contextAlice, [{}], { [ALICE]: [started] })[0];
assert.strictEqual(appContext.referenceDate, '2026-11-20');
assert.strictEqual(aliceContext.referenceDate, '2026-11-21');
const reminderItem = (text, phrase, date, time) => ({ text, list: 'todo', reminder: { phrase, date, time } });
const model = [
  reminderItem('Позвонить', 'завтра', '2026-11-22'),
  reminderItem('Записаться в понедельник в 15:00', 'в понедельник в 15:00', '2026-11-23', '15:00'),
  { ...reminderItem('Хлеб', '23 ноября', '2026-11-23'), list: 'shopping' },
  reminderItem('Ложная дата', 'послезавтра', '2026-11-22'),
  reminderItem('Некорректная дата', '23 ноября', '2026-11-31'),
  reminderItem('Только время', '15:00', '2026-11-23', '15:00'),
  reminderItem('Некорректное время', 'завтра', '2026-11-21', '25:00'),
];
const reminders = run(PARSE, wrapped({ items: model }), { [contextApp]: [appContext] })[0].items;
assert.strictEqual(reminders[0].text, 'Позвонить завтра');
assert.deepStrictEqual(reminders.map((item) => item.reminder), [
  { phrase: 'завтра', date: '2026-11-21', time: '09:00' },
  { phrase: 'в понедельник в 15:00', date: '2026-11-23', time: '15:00' },
  undefined, undefined, undefined, undefined, undefined,
]);
const parsedAlice = run('Разобрать ответ модели (Алиса)', wrapped({ items: [model[0]] }), { [contextAlice]: [aliceContext] })[0];
assert.deepStrictEqual(parsedAlice.items[0].reminder, { phrase: 'завтра', date: '2026-11-22', time: '09:00' });
const preciseContext = {
  text: 'Позвонить послезавтра. Записаться через три дня. Отправить отчёт 1 декабря в 14:30. Повторить через 4 дня. Напомнить тридцать первого февраля. Проверить завтра или послезавтра.',
  referenceDate: '2026-11-20',
};
const precise = run(PARSE, wrapped({ items: [
  reminderItem('Позвонить', 'завтра', '2026-11-21'),
  reminderItem('Записаться', 'через три дня', '2026-11-22', '13:00'),
  reminderItem('Отправить отчёт', '1 декабря в 14:30', '2026-12-02', '14:00'),
  reminderItem('Повторить', 'через 4 дня', '2026-11-24'),
  reminderItem('Напомнить', 'тридцать первого февраля', '2027-03-03'),
  reminderItem('Проверить', 'завтра или послезавтра', '2026-11-21'),
] }), { [contextApp]: [preciseContext] })[0].items;
assert.deepStrictEqual(precise.map((item) => item.reminder), [
  undefined,
  { phrase: 'через три дня', date: '2026-11-23', time: '09:00' },
  { phrase: '1 декабря в 14:30', date: '2026-12-01', time: '14:30' },
  { phrase: 'через 4 дня', date: '2026-11-24', time: '09:00' },
  undefined, undefined,
]);
console.log('✓ даты голосовых дел');

// --- categorize ---
const CAT = 'Разобрать категорию';
const WH = 'Категоризация Webhook';
const cat = (content) => run(CAT, content === undefined ? [{ error: 'x' }] : llm(content), { [WH]: [{ body: { itemId: 'item123', text: 'Кефир' } }] })[0];
assert.deepStrictEqual(cat('Молочное и яйца'), { itemId: 'item123', category: 'Молочное и яйца' });
assert.strictEqual(cat('  молочное и яйца.\n').category, 'Молочное и яйца', 'регистр, точка, пробелы');
assert.strictEqual(cat('"Бакалея"').category, 'Бакалея', 'кавычки');
assert.strictEqual(cat('«Овощи и фрукты»').category, 'Овощи и фрукты', 'ёлочки');
assert.strictEqual(cat('```\nНапитки\n```').category, 'Напитки', 'обёртка');
assert.strictEqual(cat('Категория: Аптека').category, 'Аптека', 'название внутри фразы');
assert.strictEqual(cat('Космос').category, 'Другое', 'вне списка');
assert.strictEqual(cat('').category, 'Другое', 'пустой ответ');
for (const c of CATEGORIES) assert.strictEqual(cat(c).category, c);
assert.throws(() => cat(undefined), /ответ/, 'нет ответа модели — ошибка, чтобы PocketBase повторил позже');
console.log('✓ categorize');

// --- сборка workflow ---
const names = new Set(wf.nodes.map((n) => n.name));
assert.strictEqual(names.size, wf.nodes.length, 'имена узлов не уникальны');
assert.strictEqual(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, 'id узлов не уникальны');
const targets = new Set();
for (const [from, out] of Object.entries(wf.connections)) {
  assert.ok(names.has(from), `связь от несуществующего «${from}»`);
  for (const branch of out.main) for (const c of branch) {
    assert.ok(names.has(c.node), `связь в несуществующий «${c.node}»`);
    targets.add(c.node);
  }
}
const webhooks = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook');
assert.deepStrictEqual(webhooks.map((n) => n.parameters.path).sort(), ['alice-buylist', 'buylist-app', 'buylist-categorize']);
for (const n of wf.nodes) if (!webhooks.includes(n)) assert.ok(targets.has(n.name), `узел «${n.name}» ни от чего не питается`);
for (const w of webhooks) assert.strictEqual(w.parameters.httpMethod, 'POST');

const hook = (p) => webhooks.find((n) => n.parameters.path === p).parameters;
assert.strictEqual(hook('buylist-categorize').responseMode, 'onReceived', 'категоризация отвечает сразу');
assert.strictEqual(hook('buylist-categorize').authentication, 'headerAuth');
assert.strictEqual(webhooks.find((n) => n.parameters.path === 'buylist-categorize').credentials.httpHeaderAuth.name, 'PocketBase secret');
assert.strictEqual(hook('buylist-app').responseMode, 'responseNode');
assert.strictEqual(hook('buylist-app').authentication, undefined, 'приложение шлёт токен PocketBase, а не секрет n8n');
assert.strictEqual(hook('alice-buylist').responseMode, 'responseNode');

const http = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
const pbNodes = http.filter((n) => /\/api\/buylist\//.test(n.parameters.url));
assert.strictEqual(pbNodes.length, 5, 'ingest, pair, resolve, alice/ingest, category');
const base = /^=?(https?:\/\/[^/]+)/.exec(pbNodes[0].parameters.url)[1];
for (const n of pbNodes) assert.ok(n.parameters.url.replace(/^=/, '').startsWith(base + '/api/buylist/'), `адрес PocketBase в «${n.name}»`);
const bodyOf = (n) => n.parameters.jsonBody;
for (const n of pbNodes) {
  const usesSecret = n.credentials?.httpHeaderAuth?.name === 'PocketBase secret';
  if (n.parameters.url.includes('/api/buylist/ingest')) {
    assert.ok(!usesSecret, 'ingest приложения идёт с токеном пользователя');
    const auth = n.parameters.headerParameters.parameters.find((p) => p.name === 'Authorization');
    assert.ok(auth && auth.value.includes('.token'), 'ingest пробрасывает Authorization пользователя');
    assert.ok(bodyOf(n).includes("source: 'voice'"));
  } else {
    assert.ok(usesSecret, `«${n.name}» должен ходить с секретом`);
    assert.strictEqual(n.parameters.genericAuthType, 'httpHeaderAuth');
  }
}
for (const n of http.filter((x) => /routerai\.ru/.test(x.parameters.url))) {
  assert.strictEqual(n.credentials.httpHeaderAuth.name, 'RouterAI');
  if (/chat\/completions/.test(n.parameters.url)) {
    assert.ok(bodyOf(n).includes('~deepseek/deepseek-v4-flash-latest') && bodyOf(n).includes('temperature: 0'));
    assert.ok(bodyOf(n).includes(JSON.stringify(PROMPT)) || bodyOf(n).includes(JSON.stringify(CATEGORY_PROMPT)), 'промпт в теле запроса');
  }
}
assert.strictEqual(http.filter((n) => /audio\/transcriptions/.test(n.parameters.url)).length, 1);
assert.ok(bodyOf(http.find((n) => /audio\/transcriptions/.test(n.parameters.url))).includes('format: $json.format') ||
  /\.format/.test(bodyOf(http.find((n) => /audio\/transcriptions/.test(n.parameters.url)))), 'формат аудио берётся из запроса');
console.log('✓ сборка workflow');

console.log('ok');
