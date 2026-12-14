import { randomUUID } from 'node:crypto';

const API_URL = process.env.API_URL ?? 'http://localhost:4100';

async function call<T>(method: string, path: string, token: string, body?: object): Promise<T> {
  const response = await fetch(API_URL + path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  // 409: the price exists from an earlier run.
  if (!response.ok && response.status !== 409) {
    throw new Error(`${method} ${path}: ${response.status} ${text}`);
  }
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

const admin = <T>(method: string, path: string, body?: object): Promise<T> =>
  call<T>(method, `/v1/admin/${path}`, process.env.ADMIN_TOKEN ?? '', body);

export interface TestProject {
  name: string;
  apiKey: string;
  revokeKey: () => Promise<void>;
}

export async function createProject(): Promise<TestProject> {
  const name = `E2E ${randomUUID().slice(0, 8)}`;
  const { id } = await admin<{ id: string }>('POST', 'projects', { name });
  const keys = `projects/${id}/api-keys`;
  const key = await admin<{ id: string; key: string }>('POST', keys, { name: 'e2e' });
  return { name, apiKey: key.key, revokeKey: () => admin('DELETE', `${keys}/${key.id}`) };
}

export const SCRIPT_PAYLOAD = '<img src="x" onerror="document.title = \'hacked\'">';

/** One good trace with nested spans and one failed call, both a few minutes old. */
export async function sendTraces({ apiKey }: TestProject): Promise<void> {
  await admin('POST', 'model-prices', {
    model: 'e2e-model',
    inputUsdPerMillion: '3',
    outputUsdPerMillion: '15',
    effectiveFrom: '2026-01-01T00:00:00Z',
  });
  const base = Date.now() - 5 * 60_000;
  const at = (ms: number) => new Date(base + ms).toISOString();
  const llm = { type: 'llm', model: 'e2e-model', inputTokens: 1_000 };
  await call('POST', '/v1/ingest', apiKey, {
    traces: [
      { id: 'good', name: 'good trace', startedAt: at(0), endedAt: at(3_000), userId: 'e2e-user' },
      { id: 'bad', name: 'bad trace', startedAt: at(5_000), endedAt: at(6_000) },
    ],
    spans: [
      {
        traceId: 'good',
        id: 'root',
        type: 'generic',
        name: 'agent',
        startedAt: at(0),
        endedAt: at(3_000),
      },
      {
        ...llm,
        traceId: 'good',
        id: 'answer',
        parentSpanId: 'root',
        name: 'write answer',
        outputTokens: 200,
        input: SCRIPT_PAYLOAD,
        output: 'An invented answer',
        startedAt: at(1_000),
        endedAt: at(3_000),
      },
      {
        ...llm,
        traceId: 'bad',
        id: 'failed',
        name: 'failed call',
        outputTokens: 0,
        status: 'error',
        statusMessage: 'Invented failure',
        startedAt: at(5_000),
        endedAt: at(6_000),
      },
    ],
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const { data } = await call<{ data: unknown[] }>('GET', '/v1/traces', apiKey);
    if (data.length === 2) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The worker did not store the test traces within 10 seconds');
}
