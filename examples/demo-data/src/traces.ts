import type { Span, Trace, Tracer } from '@llm-trace/sdk';

const DAY_MS = 24 * 60 * 60 * 1_000;

/** Small seeded generator (mulberry32), so that every run sends the same week of traffic. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const random = createRandom(7);
const between = (min: number, max: number): number => Math.round(min + random() * (max - min));
const pick = <T>(items: readonly [T, ...T[]]): T =>
  items[Math.floor(random() * items.length)] ?? items[0];
/** Mostly near the minimum with a long tail, like real response times. */
const duration = (min: number, max: number): number =>
  Math.round(min + (max - min) * random() ** 3);

type Question = Record<'question' | 'answer', string>;

const QUESTIONS: [Question, ...Question[]] = [
  { question: 'Where is my order 1001?', answer: 'Order 1001 left our warehouse yesterday.' },
  { question: 'Can I return a lamp after 20 days?', answer: 'Yes, returns are free for 30 days.' },
  { question: 'Do you ship to Iceland?', answer: 'We do. Delivery takes five to seven days.' },
  { question: 'My discount code does not work.', answer: 'That code expired. Here is a new one.' },
];

/** Moves through the invented time of one trace. */
class Clock {
  private time: number;

  constructor(start: number) {
    this.time = start;
  }

  now(): Date {
    return new Date(this.time);
  }

  advance(ms: number): Date {
    this.time += ms;
    return this.now();
  }
}

interface Call {
  name: string;
  model: string;
  input: unknown;
  output: unknown;
  tokens: [input: number, output: number];
  ms: number;
}

function callModel(parent: Trace | Span, clock: Clock, call: Call, error?: string): void {
  const span = parent.startSpan({
    name: call.name,
    type: 'llm',
    model: call.model,
    input: call.input,
    startedAt: clock.now(),
  });
  const endedAt = clock.advance(call.ms);
  const [inputTokens, outputTokens] = call.tokens;
  if (error === undefined) {
    span.end({ output: call.output, inputTokens, outputTokens, endedAt });
  } else {
    span.fail(new Error(error), { inputTokens, outputTokens: 0, endedAt });
  }
}

/** Retrieval, a first answer, an optional tool call, and the final answer. */
function answerQuestion(trace: Trace, clock: Clock): void {
  const { question, answer } = pick(QUESTIONS);
  const model = random() < 0.85 ? 'demo-large' : 'demo-preview';
  const prompt = [
    { role: 'system', content: 'You answer questions for an imaginary shop. (Demo data)' },
    { role: 'user', content: question },
  ];
  const agent = trace.startSpan({ name: 'support agent', input: question, startedAt: clock.now() });

  const search = agent.startSpan({
    name: 'search help articles',
    type: 'retrieval',
    input: { query: question, limit: 3 },
    startedAt: clock.now(),
  });
  callModel(search, clock, {
    name: 'rewrite query',
    model: 'demo-small',
    input: question,
    output: question.toLowerCase(),
    tokens: [between(60, 120), between(10, 30)],
    ms: duration(120, 600),
  });
  search.end({
    output: [
      { title: 'Shipping (invented article)', score: 0.82 },
      { title: 'Returns (invented article)', score: 0.64 },
    ],
    endedAt: clock.advance(duration(40, 300)),
  });

  if (random() < 0.6) {
    const tool = agent.startSpan({
      name: 'look up order',
      type: 'tool',
      input: { orderId: 1001 },
      startedAt: clock.now(),
    });
    const endedAt = clock.advance(duration(80, 900));
    if (random() < 0.08) tool.fail(new Error('Order service timed out (invented)'), { endedAt });
    else tool.end({ output: { status: 'shipped' }, endedAt });
  }

  const failure = random() < 0.05 ? 'Model is overloaded (invented)' : undefined;
  callModel(
    agent,
    clock,
    {
      name: 'write answer',
      model,
      input: prompt,
      output: answer,
      tokens: [between(900, 2_800), between(120, 480)],
      ms: duration(900, 6_500),
    },
    failure,
  );
  if (failure === undefined) agent.end({ output: answer, endedAt: clock.now() });
  else agent.fail(new Error(failure), { endedAt: clock.now() });
}

function classifyEmail(trace: Trace, clock: Clock): void {
  const { question } = pick(QUESTIONS);
  callModel(
    trace,
    clock,
    {
      name: 'classify email',
      model: 'demo-small',
      input: `Classify this invented email: ${question}`,
      output: { category: pick(['shipping', 'returns', 'other']) },
      tokens: [between(150, 700), between(5, 20)],
      ms: duration(150, 1_200),
    },
    random() < 0.02 ? 'Output was not valid JSON (invented)' : undefined,
  );
}

/** Spreads the traces over the last seven days, with quiet nights. */
export function sendDemoTraces(tracer: Tracer, count: number): void {
  const now = Date.now();
  for (let i = 0; i < count; i += 1) {
    let start: number;
    do start = now - 60_000 - random() * 7 * DAY_MS;
    while (new Date(start).getUTCHours() < 7 && random() < 0.8);

    const isQuestion = random() < 0.55;
    const clock = new Clock(start);
    const user = between(1, 24);
    const trace = tracer.startTrace({
      name: isQuestion ? 'support question' : 'incoming email',
      userId: `demo-user-${user}`,
      sessionId: `demo-session-${user}-${between(1, 3)}`,
      metadata: { invented: true, channel: isQuestion ? 'chat' : 'email' },
      startedAt: clock.now(),
    });
    if (isQuestion) answerQuestion(trace, clock);
    else classifyEmail(trace, clock);
    trace.end({ endedAt: clock.now() });
  }
}
