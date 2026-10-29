// Ответ модели → {ok, items:[{text, qty, list, category}]}. ok=false, если JSON не нашёлся.
// Модель отвечает в ```json-обёртке или без неё, иногда с пояснением вокруг.
const CATEGORIES = /*CATEGORIES*/[];

const content = $input.first().json.choices?.[0]?.message?.content;

function extract(raw) {
  if (typeof raw !== 'string') return null;
  const candidates = [raw.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) candidates.push(fenced[1].trim());
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a !== -1 && b > a) candidates.push(raw.slice(a, b + 1));
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (v && Array.isArray(v.items)) return v.items;
    } catch (e) {
      // следующий вариант
    }
  }
  return null;
}

const raw = extract(content);
if (!raw) return [{ json: { ok: false, items: [] } }];

const items = [];
for (const r of raw) {
  const text = typeof r?.text === 'string' ? r.text.trim() : '';
  if (!text) continue;
  const list = r.list === 'todo' ? 'todo' : 'shopping';
  const qty = r.qty == null ? '' : String(r.qty).trim();
  const category = list === 'todo' ? '' : CATEGORIES.includes(r.category) ? r.category : 'Другое';
  items.push({ text, qty, list, category });
}
return [{ json: { ok: true, items } }];
