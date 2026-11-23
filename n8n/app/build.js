// Собирает buylist-app-workflow.json с нуля: приложение, Алиса и категоризация.
// Запуск: node n8n/app/build.js --pb-url http://host.docker.internal:8090
const fs = require('fs');
const path = require('path');
const { PROMPT, CATEGORY_PROMPT, nodeCode } = require('./prompt');

const arg = process.argv.indexOf('--pb-url');
const pbUrl = arg === -1 ? '' : (process.argv[arg + 1] || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/\s]+/.test(pbUrl)) {
  console.error('Укажи адрес PocketBase: node n8n/app/build.js --pb-url http://host.docker.internal:8090');
  process.exit(1);
}
const PB = `${pbUrl}/api/buylist`;

const nodes = [];
const connections = {};
let seq = 0;
const add = (name, type, typeVersion, position, parameters, extra = {}) => {
  seq += 1;
  const id = `a2000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  nodes.push({ parameters, id, name, type, typeVersion, position, ...extra });
  return name;
};
// link(from, to, output): output — номер выхода узла (0 — основной, 1 — ветка else / ошибка)
const link = (from, to, output = 0) => {
  const main = (connections[from] ??= { main: [] }).main;
  while (main.length <= output) main.push([]);
  main[output].push({ node: to, type: 'main', index: 0 });
};

const RouterAI = { httpHeaderAuth: { id: '', name: 'RouterAI' } };
const PbSecret = { httpHeaderAuth: { id: '', name: 'PocketBase secret' } };
const ID = (n) => `c2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// --- заготовки узлов ---
const webhook = (name, path_, y, parameters, extra) =>
  add(name, 'n8n-nodes-base.webhook', 2, [0, y], { httpMethod: 'POST', path: path_, options: {}, ...parameters },
    { webhookId: `b2000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`, ...extra });
const code = (name, file, position, bind = []) => {
  const [marker, node] = bind;
  const jsCode = marker ? nodeCode(file).replace(`/*${marker}*/''`, JSON.stringify(node)) : nodeCode(file);
  return add(name, 'n8n-nodes-base.code', 2, position, { jsCode });
};
const voicePromptInput = 'JSON.stringify({ text: $json.text, referenceDate: $json.referenceDate })';
const check = (name, left, position) => add(name, 'n8n-nodes-base.if', 2.2, position, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: ID(seq + 1), leftValue: left, rightValue: 'true', operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  },
  options: {},
});
const switchOn = (name, kinds, position) => add(name, 'n8n-nodes-base.switch', 3.2, position, {
  rules: {
    values: kinds.map((kind, i) => ({
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: ID(seq * 10 + i), leftValue: '={{ $json.kind }}', rightValue: kind, operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      renameOutput: true,
      outputKey: kind,
    })),
  },
  options: {},
});
const respond = (name, responseBody, position, responseCode) => add(name, 'n8n-nodes-base.respondToWebhook', 1.1, position, {
  respondWith: 'json',
  responseBody,
  options: responseCode === undefined ? {} : { responseCode },
});
const llmBody = (system, user) => `={{ JSON.stringify({
  model: '~deepseek/deepseek-v4-flash-latest',
  temperature: 0,
  messages: [
    { role: 'system', content: ${JSON.stringify(system)} },
    { role: 'user', content: ${user} }
  ]
}) }}`;
const llm = (name, system, user, position, extra) => add(name, 'n8n-nodes-base.httpRequest', 4.2, position, {
  method: 'POST',
  url: 'https://routerai.ru/api/v1/chat/completions',
  authentication: 'genericCredentialType',
  genericAuthType: 'httpHeaderAuth',
  sendBody: true,
  specifyBody: 'json',
  jsonBody: llmBody(system, user),
  options: { timeout: 60000 },
}, { credentials: RouterAI, ...extra });
// запрос к PocketBase с секретом n8n; ответ с любым статусом не роняет workflow
const pb = (name, url, jsonBody, position, { tolerant = false } = {}) => add(name, 'n8n-nodes-base.httpRequest', 4.2, position, {
  method: 'POST',
  url,
  authentication: 'genericCredentialType',
  genericAuthType: 'httpHeaderAuth',
  sendBody: true,
  specifyBody: 'json',
  jsonBody,
  options: tolerant ? { timeout: 15000, response: { response: { fullResponse: true, neverError: true } } } : { timeout: 15000 },
}, { credentials: PbSecret, ...(tolerant ? { onError: 'continueRegularOutput' } : {}) });

// ============ 1. Приложение ============
const APP = 'Разобрать запрос приложения';
const APP_CONTEXT = 'Подготовить текст приложения';
webhook('Приложение Webhook', 'buylist-app', 0, { responseMode: 'responseNode' });
code(APP, 'app-request.js', [240, 0]);
switchOn('Тип запроса', ['text', 'audio', 'bad'], [460, 0]);
add('Распознать речь (RouterAI)', 'n8n-nodes-base.httpRequest', 4.2, [700, 100], {
  method: 'POST',
  url: 'https://routerai.ru/api/v1/audio/transcriptions',
  authentication: 'genericCredentialType',
  genericAuthType: 'httpHeaderAuth',
  sendBody: true,
  specifyBody: 'json',
  jsonBody: `={{ JSON.stringify({ model: 'openai/whisper-large-v3', language: 'ru', input_audio: { data: $json.audio, format: $json.format } }) }}`,
  options: { timeout: 60000 },
}, { credentials: RouterAI, onError: 'continueErrorOutput' });
code(APP_CONTEXT, 'voice-context.js', [830, 0], ['VOICE_SOURCE', APP]);
llm('Разобрать запрос (RouterAI)', PROMPT, voicePromptInput, [1040, 0], { onError: 'continueErrorOutput' });
code('Разобрать ответ модели', 'parse-items.js', [1220, 0], ['VOICE_CONTEXT', APP_CONTEXT]);
check('Разобрано?', '={{ String($json.ok) }}', [1400, 0]);
add('Записать пункты', 'n8n-nodes-base.httpRequest', 4.2, [1640, -60], {
  method: 'POST',
  url: `${PB}/ingest`,
  sendHeaders: true,
  specifyHeaders: 'keypair',
  headerParameters: { parameters: [{ name: 'Authorization', value: `={{ $('${APP}').first().json.token }}` }] },
  sendBody: true,
  specifyBody: 'json',
  jsonBody: `={{ JSON.stringify({ opId: $('${APP}').first().json.opId, groupId: $('${APP}').first().json.groupId, source: 'voice', items: $json.items }) }}`,
  options: { timeout: 15000, response: { response: { fullResponse: true, neverError: true } } },
}, { onError: 'continueRegularOutput' });
// ответ PocketBase уходит приложению как есть: тело и статус
respond('Ответить приложению',
  `={{ JSON.stringify($json.statusCode ? $json.body : { code: 'upstream_unavailable' }) }}`, [1880, -60], '={{ $json.statusCode || 502 }}');
respond('Ответ: bad_request', `={{ JSON.stringify({ code: 'bad_request' }) }}`, [700, -140], 400);
respond('Ответ: parse_failed', `={{ JSON.stringify({ code: 'parse_failed' }) }}`, [1640, 100], 422);
respond('Ответ: модель недоступна', `={{ JSON.stringify({ code: 'upstream_unavailable' }) }}`, [1180, 200], 502);

link('Приложение Webhook', APP);
link(APP, 'Тип запроса');
link('Тип запроса', APP_CONTEXT, 0);
link('Тип запроса', 'Распознать речь (RouterAI)', 1);
link('Тип запроса', 'Ответ: bad_request', 2);
link('Распознать речь (RouterAI)', APP_CONTEXT, 0);
link(APP_CONTEXT, 'Разобрать запрос (RouterAI)');
// не удалось распознать речь — повтор не поможет (формат или тишина): 422
link('Распознать речь (RouterAI)', 'Ответ: parse_failed', 1);
link('Разобрать запрос (RouterAI)', 'Разобрать ответ модели', 0);
// модель недоступна — приложение повторит позже: 502
link('Разобрать запрос (RouterAI)', 'Ответ: модель недоступна', 1);
link('Разобрать ответ модели', 'Разобрано?');
link('Разобрано?', 'Записать пункты', 0);
link('Разобрано?', 'Ответ: parse_failed', 1);
link('Записать пункты', 'Ответить приложению');

// ============ 2. Алиса ============
const ALICE = 'Разобрать запрос Алисы';
const ALICE_CONTEXT = 'Подготовить фразу Алисы';
const reply = (text, endSession = true) =>
  `={{ JSON.stringify({ version: $('${ALICE}').first().json.version, response: { text: ${text}, end_session: ${endSession} } }) }}`;
const who = `{ yandexUserId: $('${ALICE}').first().json.yandexUserId, applicationId: $('${ALICE}').first().json.applicationId }`;

webhook('Алиса Webhook', 'alice-buylist', 600, { responseMode: 'responseNode' });
code(ALICE, 'alice-request.js', [240, 600]);
switchOn('Тип запроса Алисы', ['pair', 'ping', 'items', 'deny'], [460, 600]);
respond('Алисе: нет доступа', reply(JSON.stringify('Нет доступа.')), [700, 400]);
respond('Алисе: проверка связи', reply(JSON.stringify('Продиктуй список покупок или дел.'), false), [700, 500]);
pb('Привязать Алису', `${PB}/alice/pair`,
  `={{ JSON.stringify({ code: $('${ALICE}').first().json.code, ...${who} }) }}`, [700, 640], { tolerant: true });
respond('Алисе: привязка',
  reply(`$json.statusCode === 200 ? 'Готово, Алиса подключена.' : $json.statusCode === 404 ? 'Код не подошёл. Возьми новый в приложении.' : 'Не получилось подключить, попробуй ещё раз.'`),
  [940, 640]);
pb('Кто говорит', `${PB}/alice/resolve`, `={{ JSON.stringify(${who}) }}`, [700, 780], { tolerant: true });
check('Привязана?', `={{ String($json.statusCode === 200) }}`, [940, 780]);
respond('Алисе: записала', reply(JSON.stringify('Записала.')), [1180, 740]);
// не привязана (404) или PocketBase недоступен: отвечаем и дальше не идём
respond('Алисе: не привязана',
  reply(`$json.statusCode === 404 ? 'Сначала подключи Алису в приложении: Настройки, Подключить Алису.' : 'Не получилось записать, попробуй ещё раз.'`),
  [1180, 860]);
code(ALICE_CONTEXT, 'voice-context.js', [1380, 740], ['VOICE_SOURCE', ALICE]);
llm('Разобрать фразу (RouterAI)', PROMPT, voicePromptInput, [1570, 740]);
code('Разобрать ответ модели (Алиса)', 'parse-items.js', [1760, 740], ['VOICE_CONTEXT', ALICE_CONTEXT]);
check('Разобрано (Алиса)?', '={{ String($json.ok) }}', [1880, 740]);
pb('Записать пункты Алисы', `${PB}/alice/ingest`,
  `={{ JSON.stringify({ opId: $('${ALICE}').first().json.opId, ...${who}, items: $json.items }) }}`, [2120, 740]);

link('Алиса Webhook', ALICE);
link(ALICE, 'Тип запроса Алисы');
link('Тип запроса Алисы', 'Привязать Алису', 0);
link('Тип запроса Алисы', 'Алисе: проверка связи', 1);
link('Тип запроса Алисы', 'Кто говорит', 2);
link('Тип запроса Алисы', 'Алисе: нет доступа', 3);
link('Привязать Алису', 'Алисе: привязка');
link('Кто говорит', 'Привязана?');
link('Привязана?', 'Алисе: записала', 0);
link('Привязана?', 'Алисе: не привязана', 1);
link('Алисе: записала', ALICE_CONTEXT);
link(ALICE_CONTEXT, 'Разобрать фразу (RouterAI)');
link('Разобрать фразу (RouterAI)', 'Разобрать ответ модели (Алиса)');
link('Разобрать ответ модели (Алиса)', 'Разобрано (Алиса)?');
link('Разобрано (Алиса)?', 'Записать пункты Алисы', 0);

// ============ 3. Категоризация (зовёт PocketBase) ============
const HOOK = 'Категоризация Webhook';
webhook(HOOK, 'buylist-categorize', 1200, { authentication: 'headerAuth', responseMode: 'onReceived' }, { credentials: PbSecret });
llm('Определить категорию (RouterAI)', CATEGORY_PROMPT, '$json.body.text', [240, 1200]);
code('Разобрать категорию', 'categorize.js', [480, 1200]);
pb('Записать категорию', `=${PB}/items/{{ $json.itemId }}/category`, `={{ JSON.stringify({ category: $json.category }) }}`, [720, 1200]);

link(HOOK, 'Определить категорию (RouterAI)');
link('Определить категорию (RouterAI)', 'Разобрать категорию');
link('Разобрать категорию', 'Записать категорию');

const wf = {
  name: 'Buy list: приложение, Алиса, категории',
  nodes,
  connections,
  settings: { executionOrder: 'v1' },
  pinData: {},
};
fs.writeFileSync(path.join(__dirname, 'buylist-app-workflow.json'), JSON.stringify(wf, null, 2) + '\n');
console.log(`собрано: ${nodes.length} узлов, PocketBase: ${pbUrl}`);
