import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin } from '../auth/access.js';
import { generateApiKey } from '../auth/api-key.js';
import { errorResponseSchema, notFound } from '../common/errors.js';
import {
  decodeCursor,
  type Page,
  type PageQuery,
  pageQuerySchema,
  pageSchema,
  type Position,
  toPage,
} from '../common/pagination.js';
import { ApiKeysRepository } from './api-keys.repository.js';
import { ProjectsRepository } from './projects.repository.js';
import {
  type ApiKey,
  apiKeySchema,
  createApiKeySchema,
  type CreatedApiKey,
  createdApiKeySchema,
  createProjectSchema,
  type Project,
  projectSchema,
} from './projects.schemas.js';

const uuid = z.uuid();
const byCreation = (row: { createdAt: string; id: string }): Position => ({
  at: row.createdAt,
  id: row.id,
});

@ApiTags('admin')
@Admin()
@Controller('v1/admin/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly apiKeys: ApiKeysRepository,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Create a project' })
  @ApiResponse({ status: 201, standardSchema: projectSchema })
  async create(
    @Body({ schema: createProjectSchema }) body: z.infer<typeof createProjectSchema>,
  ): Promise<Project> {
    return this.projects.create(body.name);
  }

  @Get()
  @ApiOperation({ summary: 'List projects, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(projectSchema) })
  async list(@Query({ schema: pageQuerySchema }) query: PageQuery): Promise<Page<Project>> {
    const rows = await this.projects.list(query.limit + 1, uuidPosition(query.cursor));
    return toPage(rows, query.limit, byCreation);
  }

  @Post(':projectId/api-keys')
  @ApiOperation({ summary: 'Create an API key. The key itself is returned only once.' })
  @ApiResponse({ status: 201, standardSchema: createdApiKeySchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async createKey(
    @Param('projectId', { schema: uuid }) projectId: string,
    @Body({ schema: createApiKeySchema }) body: z.infer<typeof createApiKeySchema>,
  ): Promise<CreatedApiKey> {
    const generated = generateApiKey();
    const apiKey = await this.apiKeys.create(projectId, body.name, generated);
    if (apiKey === undefined) throw notFound('Project');
    return { ...apiKey, key: generated.key };
  }

  @Get(':projectId/api-keys')
  @ApiOperation({ summary: "List a project's API keys, newest first, including revoked ones" })
  @ApiResponse({ status: 200, standardSchema: pageSchema(apiKeySchema) })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async listKeys(
    @Param('projectId', { schema: uuid }) projectId: string,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<ApiKey>> {
    if (!(await this.projects.exists(projectId))) throw notFound('Project');
    const rows = await this.apiKeys.list(projectId, query.limit + 1, uuidPosition(query.cursor));
    return toPage(rows, query.limit, byCreation);
  }

  @Delete(':projectId/api-keys/:keyId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke an API key. Takes effect on the next request.' })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async revokeKey(
    @Param('projectId', { schema: uuid }) projectId: string,
    @Param('keyId', { schema: uuid }) keyId: string,
  ): Promise<void> {
    if (!(await this.apiKeys.revoke(projectId, keyId))) throw notFound('API key');
  }
}

const uuidPosition = (cursor: string | undefined): Position | undefined =>
  cursor === undefined ? undefined : decodeCursor(cursor, uuid);
