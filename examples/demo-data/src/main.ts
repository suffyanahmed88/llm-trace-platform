/**
 * Fills a new project with a week of invented traces of an imaginary shop's support assistant.
 * No model is called: every prompt, answer, user, price and duration is made up.
 */
import { Tracer } from '@llm-trace/sdk';
import { sendDemoTraces } from './traces.ts';

const TRACE_COUNT = 320;

const apiUrl = process.env['API_URL'] ?? 'http://localhost:4100';
const adminToken = process.env['ADMIN_TOKEN'] ?? '';
if (adminToken === '') {
  console.error('ADMIN_TOKEN is not set. Run "npm run setup" first.');
  process.exit(1);
}

async function admin(path: string, body: object, accepted: number[] = [201]): Promise<unknown> {
  const response = await fetch(`${apiUrl}/v1/admin/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!accepted.includes(response.status)) {
    throw new Error(`POST /v1/admin/${path}: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

// Fictional models. A third one, demo-preview, has no price on purpose.
const PRICES = [
  { model: 'demo-large', inputUsdPerMillion: '3', outputUsdPerMillion: '15' },
  { model: 'demo-small', inputUsdPerMillion: '0.25', outputUsdPerMillion: '1.25' },
];
for (const price of PRICES) {
  // 409: an earlier run has added this price already.
  await admin('model-prices', { ...price, effectiveFrom: '2026-01-01T00:00:00Z' }, [201, 409]);
}

const project = (await admin('projects', { name: 'Demo shop (invented data)' })) as { id: string };
const { key } = (await admin(`projects/${project.id}/api-keys`, { name: 'demo' })) as {
  key: string;
};

let problems = 0;
const tracer = new Tracer({
  baseUrl: apiUrl,
  apiKey: key,
  environment: 'demo',
  onError: (error) => {
    problems += 1;
    console.error(error.message);
  },
});
sendDemoTraces(tracer, TRACE_COUNT);
await tracer.shutdown(60_000);

if (problems > 0) process.exit(1);
console.log(`Sent ${TRACE_COUNT} invented traces to ${apiUrl}.`);
console.log('Sign in to the dashboard with this API key. It is not shown again:');
console.log(key);
