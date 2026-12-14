import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export interface SentItem {
  id: string;
  version: number;
  [field: string]: unknown;
}

export interface Received {
  traces: SentItem[];
  spans: SentItem[];
}

interface Reply {
  status: number;
  headers?: Record<string, string>;
  delayMs?: number;
}

/** A scriptable ingest endpoint, for failures that the real API cannot produce on demand. */
export class FakeApi {
  readonly requests: { body: Received; bytes: number; authorization: string | undefined }[] = [];
  /** Decides the reply to each request; accepts everything by default. */
  reply: (body: Received, attempt: number) => Reply = () => ({ status: 202 });

  private constructor(private readonly server: Server) {}

  static async start(): Promise<FakeApi> {
    const server = createServer();
    const api = new FakeApi(server);
    server.on('request', (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = JSON.parse(raw.toString('utf8')) as Received;
        const { authorization } = req.headers;
        api.requests.push({ body, bytes: raw.length, authorization });
        const { status, headers = {}, delayMs = 0 } = api.reply(body, api.requests.length);
        void sleep(delayMs).then(() => res.writeHead(status, headers).end('{}'));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return api;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  get spans(): SentItem[] {
    return this.requests.flatMap((request) => request.body.spans);
  }

  get traces(): SentItem[] {
    return this.requests.flatMap((request) => request.body.traces);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
