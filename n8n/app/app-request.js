// Запрос приложения: {opId, groupId, text} или {opId, groupId, audio (base64), format}.
// Токен PocketBase приходит в заголовке Authorization и уходит дальше как есть.

// TODO(Task 6, Step 1): формат аудио, который принимает RouterAI, ещё не проверен curl-ом —
// 'm4a' — заглушка. Когда формат выяснится, поменяй её здесь (и в README, раздел «n8n для приложения»).
const DEFAULT_AUDIO_FORMAT = 'm4a';

const req = $input.first().json;
const body = req.body && typeof req.body === 'object' ? req.body : {};
const headers = req.headers ?? {};
const str = (v) => (typeof v === 'string' ? v.trim() : '');

const token = str(headers.authorization ?? headers.Authorization);
const opId = str(body.opId);
const groupId = str(body.groupId);
const text = str(body.text);
const audio = str(body.audio);
const format = str(body.format) || DEFAULT_AUDIO_FORMAT;

if (!token || !opId || !groupId || (!text && !audio) || !/^[a-z0-9]{1,10}$/i.test(format)) {
  return [{ json: { kind: 'bad' } }];
}
const receivedAt = Date.now();
const spokenAt = Number.isSafeInteger(body.createdAt) && body.createdAt > 0 && body.createdAt <= receivedAt
  ? body.createdAt : receivedAt;
const context = { opId, groupId, token, spokenAt };
if (text) return [{ json: { kind: 'text', ...context, text } }];
return [{ json: { kind: 'audio', ...context, audio, format } }];
