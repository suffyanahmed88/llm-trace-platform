import { type AddressInfo, type Server } from 'node:net';
import { type TraceError, Tracer } from '@llm-trace/sdk';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type TraceDetail } from '../src/traces/traces.schemas.js';
import { Harness, type TestProject } from './harness.js';

let api: Harness;
let project: TestProject;
let baseUrl: string;

beforeAll(async () => {
  api = await Harness.start();
  await api.startWorker();
  project = await api.createProject();
  await api.app.listen(0, '127.0.0.1');
  const server = api.app.getHttpServer() as Server;
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => api.stop());

const createTracer = (errors: TraceError[], apiKey = project.apiKey.key) =>
  new Tracer({ baseUrl, apiKey, flushOnExit: false, onError: (error) => errors.push(error) });

const getTrace = async (id: string): Promise<TraceDetail> => {
  await api.drain();
  const res = await project.client.get(`/v1/traces/${id}`).expect(200);
  return res.body as TraceDetail;
};

it('delivers a trace whose spans end after they were first sent', async () => {
  const errors: TraceError[] = [];
  const tracer = createTracer(errors);
  const trace = tracer.startTrace({ name: 'question', sessionId: 'session-1' });
  const agent = trace.startSpan({ name: 'agent', input: { question: 'Why?' } });
  const call = agent.startSpan({ name: 'answer', type: 'llm', model: 'some-model' });

  await tracer.flush();
  expect(await getTrace(trace.id)).toMatchObject({
    name: 'question',
    endedAt: null,
    spans: [{ id: agent.id, endedAt: null, children: [{ id: call.id, inputTokens: null }] }],
  });

  call.end({ output: 'Because.', inputTokens: 12, outputTokens: 3 });
  agent.fail(new Error('Guardrail rejected the answer'));
  trace.end();
  await tracer.shutdown();

  const finished = await getTrace(trace.id);
  expect(finished).toMatchObject({
    inputTokens: 12,
    outputTokens: 3,
    errorCount: 1,
    spans: [
      {
        id: agent.id,
        status: 'error',
        statusMessage: 'Guardrail rejected the answer',
        children: [{ id: call.id, status: 'ok', outputTokens: 3 }],
      },
    ],
  });
  expect(finished.endedAt).not.toBeNull();
  expect(finished.spans[0]?.durationMs).toBeGreaterThanOrEqual(0);
  expect(errors).toEqual([]);
});

it('turns unusual values into something the API accepts', async () => {
  const errors: TraceError[] = [];
  const tracer = createTracer(errors);
  const cyclic: Record<string, unknown> = { text: 'null \u0000 and half \ud83d', big: 1n };
  cyclic['self'] = cyclic;
  let deep: unknown = 'x';
  for (let i = 0; i < 200; i++) deep = { deep };

  const trace = tracer.startTrace({ name: 'n'.repeat(5_000), metadata: { cyclic } });
  trace.startSpan({ name: 'odd', input: cyclic }).end({ output: deep });
  trace.startSpan({ name: 'too big', input: 'x'.repeat(3_000_000) }).fail('failed\u0000');
  await tracer.shutdown();

  // A single rejected item would show up here as a delivery failure.
  expect(errors.map((error) => error.code)).toEqual(['payload_omitted', 'payload_omitted']);
  expect((await getTrace(trace.id)).spanCount).toBe(2);
});

it('reports a rejected key without throwing', async () => {
  const errors: TraceError[] = [];
  const tracer = createTracer(errors, 'ltp_wrong');
  tracer.startTrace().end();
  await tracer.shutdown();
  expect(errors).toMatchObject([{ code: 'delivery_failed', lostItems: 1 }]);
});
