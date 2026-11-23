const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildWorkflow } = require('./build-push');

test('push workflow authenticates the webhook and uses a service account for FCM', () => {
  const workflow = buildWorkflow('test-firebase');
  const [webhook, request] = workflow.nodes;
  assert.equal(webhook.parameters.authentication, 'headerAuth');
  assert.equal(webhook.parameters.path, 'buylist-push');
  assert.deepEqual(Object.keys(webhook.credentials), ['httpHeaderAuth']);
  assert.equal(request.parameters.url, 'https://fcm.googleapis.com/v1/projects/test-firebase/messages:send');
  assert.deepEqual(Object.keys(request.credentials), ['googleApi']);
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
});

test('push workflow distinguishes accepted, expired, throttled and rejected messages', () => {
  const code = buildWorkflow('test-firebase').nodes[2].parameters.jsCode;
  const summarize = (json) => new Function('$input', code)({ first: () => ({ json }) })[0].json;
  assert.deepEqual(summarize({ statusCode: 200, body: { name: 'message-id' } }), { result: 'sent' });
  assert.deepEqual(summarize({ statusCode: 404, body: { error: { details: [{ errorCode: 'UNREGISTERED' }] } } }), { result: 'unregistered' });
  assert.deepEqual(summarize({ statusCode: 429, headers: { 'retry-after': '120' } }), { result: 'retry', retryAfter: 120 });
  assert.deepEqual(summarize({ statusCode: 400, body: {} }), { result: 'rejected' });
});
