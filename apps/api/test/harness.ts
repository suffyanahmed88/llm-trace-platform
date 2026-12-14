import { setTimeout as sleep } from 'node:timers/promises';
import { type EvaluationRunDetail, type Project } from '@llm-trace/contracts';
import { type NestExpressApplication } from '@nestjs/platform-express';
import request, { type Test } from 'supertest';
import { createApp } from '../src/app.js';
import { type ProjectId } from '../src/auth/principal.js';
import { type ApiConfig, type WorkerConfig } from '../src/config/config.js';
import { Database } from '../src/database/database.js';
import { IngestQueue } from '../src/ingest/ingest.queue.js';
import { type CreatedApiKey } from '../src/projects/projects.schemas.js';
import { createWorker } from '../src/worker.module.js';
import { ADMIN_TOKEN, testConfig } from './env.js';

type Method = 'get' | 'post' | 'put' | 'delete';

/** An authenticated client, for a project or for the admin. */
export class ApiClient {
  constructor(
    private readonly app: NestExpressApplication,
    private readonly token: string,
  ) {}

  get = (path: string) => this.send('get', path);
  post = (path: string, body?: object) => this.send('post', path).send(body);
  put = (path: string, body: object) => this.send('put', path).send(body);
  delete = (path: string) => this.send('delete', path);

  private send(method: Method, path: string): Test {
    return request(this.app.getHttpServer())[method](path).auth(this.token, { type: 'bearer' });
  }
}

export interface TestProject {
  id: ProjectId;
  apiKey: CreatedApiKey;
  client: ApiClient;
}

/** The real application against real Postgres and Redis. Nothing is mocked. */
export class Harness {
  readonly admin: ApiClient;
  readonly db: Database;
  readonly queue: IngestQueue;
  private readonly workers: NestExpressApplication[] = [];

  private constructor(
    readonly app: NestExpressApplication,
    readonly config: ApiConfig & WorkerConfig,
  ) {
    this.admin = new ApiClient(app, ADMIN_TOKEN);
    this.db = app.get(Database);
    this.queue = app.get(IngestQueue);
  }

  static async start(env: Record<string, string> = {}): Promise<Harness> {
    const config = testConfig(env);
    const app = await createApp(config);
    await app.init();
    return new Harness(app, config);
  }

  async createProject(): Promise<TestProject> {
    const project = await this.admin.post('/v1/admin/projects', { name: 'Test project' });
    const { id } = project.body as Project;
    const key = await this.admin.post(`/v1/admin/projects/${id}/api-keys`, { name: 'Test key' });
    const apiKey = key.body as CreatedApiKey;
    return { id: id as ProjectId, apiKey, client: this.clientFor(apiKey.key) };
  }

  clientFor = (token: string) => new ApiClient(this.app, token);

  async startWorker(): Promise<NestExpressApplication> {
    const worker = await createWorker(this.config);
    await worker.init();
    this.workers.push(worker);
    return worker;
  }

  /** Waits until every accepted batch is either stored or a dead letter. */
  async drain(): Promise<void> {
    const deadline = Date.now() + 15_000;
    while ((await this.queue.pending()) > 0) {
      if (Date.now() > deadline) throw new Error('The ingest queue did not drain');
      await sleep(10);
    }
  }

  /** Sends a batch and waits for it to be stored. */
  async ingest(client: ApiClient, batch: object): Promise<void> {
    await client.post('/v1/ingest', batch).expect(202);
    await this.drain();
  }

  /** Waits until no score of a run is pending. */
  async waitForScores(client: ApiClient, runId: string): Promise<EvaluationRunDetail> {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const res = await client.get(`/v1/evaluation-runs/${runId}`).expect(200);
      const run = res.body as EvaluationRunDetail;
      if (run.scorers.every((scorer) => scorer.pending === 0)) return run;
      if (Date.now() > deadline) throw new Error(`The run ${runId} was not scored in time`);
      await sleep(20);
    }
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
    await this.app.close();
  }
}
