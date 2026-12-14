import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';

export interface JudgeCall {
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: {
    model: string;
    messages: { role: string; content: string }[];
    max_completion_tokens: number;
    response_format: { json_schema: { strict: boolean; schema: object } };
  };
}

export interface JudgeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Never answers, as a provider that hangs. */
  isSilent?: boolean;
  delayMs?: number;
}

/** A reply in the form of the Chat Completions API. */
export const verdict = (content: string, choice: object = {}): JudgeReply => ({
  body: {
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content }, ...choice }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  },
});

export const scored = (score: number, reason = 'because'): JudgeReply =>
  verdict(JSON.stringify({ reason, score }));

/** Stands in for a model provider. No test calls a real one. */
export class JudgeServer {
  readonly calls: JudgeCall[] = [];
  /** What to answer. Gets the call and its number, counted from 1. */
  reply: (call: JudgeCall, count: number) => JudgeReply = () => scored(5);

  private constructor(private readonly server: Server) {}

  static async start(): Promise<JudgeServer> {
    const server = createServer((req, res) => {
      void json(req).then((body) => {
        const call = { path: req.url, headers: req.headers, body: body as JudgeCall['body'] };
        judge.calls.push(call);
        const reply = judge.reply(call, judge.calls.length);
        if (reply.isSilent === true) return;
        setTimeout(() => {
          res.writeHead(reply.status ?? 200, reply.headers).end(JSON.stringify(reply.body ?? {}));
        }, reply.delayMs ?? 0);
      });
    });
    const judge = new JudgeServer(server);
    await once(server.listen(0, '127.0.0.1'), 'listening');
    return judge;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    this.server.close();
    await once(this.server, 'close');
  }
}
