import {
  clientId,
  type Dataset,
  type DatasetItem,
  datasetItemSchema,
  datasetParamsSchema,
  datasetSchema,
  type DatasetVersion,
  type DatasetVersionInput,
  datasetVersionInputSchema,
  datasetVersionParamsSchema,
  datasetVersionSchema,
  type ItemFromSpan,
  itemFromSpanSchema,
  type NumberPageQuery,
  numberPageQuerySchema,
  type Page,
  type PageQuery,
  pageQuerySchema,
  pageSchema,
} from '@llm-trace/contracts';
import { Body, Controller, Get, HttpStatus, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { type z } from 'zod';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { errorResponseSchema, notFound } from '../common/errors.js';
import { creationPosition, decodeCursor, toNumberPage, toPage } from '../common/pagination.js';
import { DatasetsRepository } from './datasets.repository.js';

type DatasetParams = z.infer<typeof datasetParamsSchema>;
type DatasetVersionParams = z.infer<typeof datasetVersionParamsSchema>;

@ApiTags('datasets')
@ProjectScoped()
@Controller('v1/datasets')
export class DatasetsController {
  constructor(private readonly datasets: DatasetsRepository) {}

  @Get()
  @ApiOperation({ summary: 'List datasets, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(datasetSchema) })
  async list(
    @CurrentProject() projectId: ProjectId,
    @Query({ schema: pageQuerySchema }) { limit, cursor }: PageQuery,
  ): Promise<Page<Dataset>> {
    const after = cursor === undefined ? undefined : decodeCursor(cursor, clientId);
    return toPage(await this.datasets.list(projectId, limit + 1, after), limit, creationPosition);
  }

  @Get(':datasetId')
  @ApiOperation({ summary: 'Get a dataset' })
  @ApiResponse({ status: 200, standardSchema: datasetSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async get(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetParamsSchema }) { datasetId }: DatasetParams,
  ): Promise<Dataset> {
    const dataset = await this.datasets.find(projectId, datasetId);
    if (dataset === undefined) throw notFound('Dataset');
    return dataset;
  }

  @Get(':datasetId/versions')
  @ApiOperation({ summary: 'List the versions of a dataset, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(datasetVersionSchema) })
  async listVersions(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetParamsSchema }) { datasetId }: DatasetParams,
    @Query({ schema: numberPageQuerySchema }) { limit, cursor }: NumberPageQuery,
  ): Promise<Page<DatasetVersion>> {
    const rows = await this.datasets.listVersions(projectId, datasetId, limit + 1, cursor);
    return toNumberPage(rows, limit, (row) => row.version);
  }

  @Post(':datasetId/versions')
  @ApiOperation({
    summary: 'Publish the complete list of items as a new version',
    description:
      'The first version creates the dataset. Versions never change. If the items are the same as ' +
      'in the latest version, that version is returned with status 200.',
  })
  @ApiResponse({ status: 200, standardSchema: datasetVersionSchema })
  @ApiResponse({ status: 201, standardSchema: datasetVersionSchema })
  async publish(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetParamsSchema }) { datasetId }: DatasetParams,
    @Body({ schema: datasetVersionInputSchema }) body: DatasetVersionInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DatasetVersion> {
    const { version, created } = await this.datasets.publish(projectId, datasetId, body);
    if (!created) res.status(HttpStatus.OK);
    return version;
  }

  @Post(':datasetId/items/from-span')
  @ApiOperation({
    summary: 'Publish a new version with one more item, taken from a span',
    description: "The span's input becomes the input of the item.",
  })
  @ApiResponse({ status: 201, standardSchema: datasetVersionSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  addItemFromSpan(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetParamsSchema }) { datasetId }: DatasetParams,
    @Body({ schema: itemFromSpanSchema }) body: ItemFromSpan,
  ): Promise<DatasetVersion> {
    return this.datasets.addItemFromSpan(projectId, datasetId, body);
  }

  @Get(':datasetId/versions/:version')
  @ApiOperation({ summary: 'Get a version of a dataset' })
  @ApiResponse({ status: 200, standardSchema: datasetVersionSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async getVersion(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetVersionParamsSchema }) params: DatasetVersionParams,
  ): Promise<DatasetVersion> {
    const version = await this.datasets.findVersion(projectId, params.datasetId, params.version);
    if (version === undefined) throw notFound('Dataset version');
    return version;
  }

  @Get(':datasetId/versions/:version/items')
  @ApiOperation({ summary: 'List the items of a version in their original order' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(datasetItemSchema) })
  async listItems(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: datasetVersionParamsSchema }) params: DatasetVersionParams,
    @Query({ schema: numberPageQuerySchema }) { limit, cursor }: NumberPageQuery,
  ): Promise<Page<DatasetItem>> {
    const { datasetId, version } = params;
    const rows = await this.datasets.listItems(projectId, datasetId, version, limit + 1, cursor);
    return toNumberPage(rows, limit, (item) => item.position);
  }
}
