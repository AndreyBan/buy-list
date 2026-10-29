// Ответ модели (название категории) → {itemId, category}. Вне списка — «Другое».
const CATEGORIES = /*CATEGORIES*/[];

const content = $input.first().json.choices?.[0]?.message?.content;
// без ответа модели не пишем «Другое»: пусть PocketBase повторит позже
if (typeof content !== 'string') throw new Error('нет ответа модели');

const key = (s) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const answer = key(content);
const exact = CATEGORIES.find((c) => key(c) === answer);
// модель могла написать фразу: берём ту категорию, что названа раньше
const inside = CATEGORIES.map((c) => ({ c, at: answer.indexOf(key(c)) }))
  .filter((x) => x.at !== -1)
  .sort((x, y) => x.at - y.at)[0]?.c;

const itemId = $('Категоризация Webhook').first().json.body.itemId;
return [{ json: { itemId, category: exact ?? inside ?? 'Другое' } }];
