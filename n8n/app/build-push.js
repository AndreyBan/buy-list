// Run: node n8n/app/build-push.js --project-id YOUR_FIREBASE_PROJECT > /tmp/buylist-push.json

function summarize({ statusCode, body, headers }) {
  if (statusCode === 200 && body?.name) return { result: 'sent' };
  if (body?.error?.details?.some((detail) => detail.errorCode === 'UNREGISTERED')) return { result: 'unregistered' };
  if (statusCode >= 400 && statusCode < 500 && ![401, 403, 408, 429].includes(statusCode)) return { result: 'rejected' };
  const after = headers?.['retry-after'];
  const seconds = Number(after) || Math.ceil((Date.parse(after) - Date.now()) / 1000);
  return seconds > 0 ? { result: 'retry', retryAfter: seconds } : { result: 'retry' };
}

function buildWorkflow(projectId) {
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    throw new Error('Укажите Firebase Project ID через --project-id');
  }
  const steps = [
    {
      name: 'Приём от PocketBase', type: 'webhook', typeVersion: 2,
      webhookId: '66965529-2536-4d1d-9f90-f39954d4f078',
      parameters: { httpMethod: 'POST', path: 'buylist-push', authentication: 'headerAuth', responseMode: 'responseNode', options: {} },
      credentials: { httpHeaderAuth: { id: '', name: 'PocketBase secret' } },
    },
    {
      name: 'Отправить в FCM', type: 'httpRequest', typeVersion: 4.2,
      parameters: {
        method: 'POST', url: `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
        authentication: 'predefinedCredentialType', nodeCredentialType: 'googleApi',
        sendBody: true, specifyBody: 'json',
        jsonBody: '={{ JSON.stringify({ message: { token: $json.body.token, data: $json.body.data, android: { priority: "HIGH", ttl: `${$json.body.ttl}s` } } }) }}',
        options: { timeout: 2500, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
      },
      credentials: { googleApi: { id: '', name: 'Buy list Firebase' } },
    },
    {
      name: 'Результат доставки', type: 'code', typeVersion: 2,
      parameters: { jsCode: `return [{ json: (${summarize.toString()})($input.first().json) }];` },
    },
    {
      name: 'Ответить PocketBase', type: 'respondToWebhook', typeVersion: 1.1,
      parameters: { respondWith: 'json', responseBody: '={{ $json }}', options: {} },
    },
  ];
  const nodes = steps.map((step, i) => ({
    ...step, type: `n8n-nodes-base.${step.type}`, position: [i * 240, 0],
    id: `66965529-2536-4d1d-9f90-f39954d4f07${i}`,
  }));
  const connections = {};
  for (let i = 0; i < nodes.length - 1; i++) {
    connections[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, type: 'main', index: 0 }]] };
  }
  return {
    name: 'Buy list: Android push', nodes, connections, active: false,
    settings: {
      executionOrder: 'v1', saveDataErrorExecution: 'none', saveDataSuccessExecution: 'none',
      saveManualExecutions: false, saveExecutionProgress: false,
    },
  };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const projectId = args[0] === '--project-id' ? args[1] : undefined;
    console.log(JSON.stringify(buildWorkflow(projectId), null, 2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}

module.exports = { buildWorkflow };
