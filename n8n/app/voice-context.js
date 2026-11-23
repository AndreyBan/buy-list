// The app can send text directly or receive it from Whisper. Alice already sent text.
const source = $(/*VOICE_SOURCE*/'').first().json;
const text = source.utterance ?? source.text ?? $input.first().json.text ?? '';
const parts = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
}).formatToParts(new Date(source.spokenAt));
const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
return [{ json: { text, referenceDate: `${year}-${month}-${day}` } }];
