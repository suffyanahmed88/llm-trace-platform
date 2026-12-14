import { type NestExpressApplication } from '@nestjs/platform-express';
import request, { type Test } from 'supertest';
import { createApp } from '../src/app.js';
import { type ProjectId } from '../src/auth/project-context.js';
import { type ApiConfig } from '../src/config/config.js';
import { Database } from '../src/database/database.js';
import { type CreatedApiKey, type Project } from '../src/projects/projects.schemas.js';
import { ADMIN_TOKEN, testConfig } from './env.js';

type Method = 'get' | 'post' | 'delete';

/** An authenticated client, for a project or for the admin. */
export class ApiClient {
  constructor(
    private readonly app: NestExpressApplication,
    private readonly token: string,
  ) {}

  get = (path: string) => this.send('get', path);
  post = (path: string, body?: object) => this.send('post', path).send(body);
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

  private constructor(
    readonly app: NestExpressApplication,
    readonly config: ApiConfig,
  ) {
    this.admin = new ApiClient(app, ADMIN_TOKEN);
    this.db = app.get(Database);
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

  stop = () => this.app.close();
}
