// Навык Алисы: решаем, что это — код привязки, проверка связи, пункты или чужой запрос.
// Необязательно: id навыка из консоли Яндекс Диалогов, чтобы чужие запросы отбрасывались.
const SKILL_ID = '';

const req = $input.first().json.body ?? {};
const version = req.version ?? '1.0';
const session = req.session ?? {};
const utterance = (req.request?.original_utterance ?? '').trim();
const base = {
  yandexUserId: session.user?.user_id ?? session.user_id ?? '',
  applicationId: session.application?.application_id ?? '',
  opId: session.session_id ? `${session.session_id}:${session.message_id}` : '',
  version,
};

if (SKILL_ID && session.skill_id !== SKILL_ID) {
  return [{ json: { kind: 'deny', ...base } }];
}
const code = /код\s*(\d{4})/i.exec(utterance);
if (code) return [{ json: { kind: 'pair', code: code[1], ...base } }];
if (!utterance || utterance.toLowerCase() === 'ping') {
  return [{ json: { kind: 'ping', ...base } }];
}
return [{ json: { kind: 'items', utterance, ...base } }];
