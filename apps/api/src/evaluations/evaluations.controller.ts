import {
  clientId,
  type EvaluationResult,
  type EvaluationResultListQuery,
  evaluationResultListQuerySchema,
  evaluationResultSchema,
  type EvaluationResultsInput,
  evaluationResultsInputSchema,
  type EvaluationRun,
  type EvaluationRunDetail,
  evaluationRunDetailSchema,
  type EvaluationRunInput,
  evaluationRunInputSchema,
  type EvaluationRunListQuery,
  evaluationRunListQuerySchema,
  evaluationRunParamsSchema,
  evaluationRunSchema,
  type Page,
  pageSchema,
  type ResultsAccepted,
  resultsAcceptedSchema,
} from '@llm-trace/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { type z } from 'zod';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { ApiError, errorResponseSchema } from '../common/errors.js';
import { creationPosition, decodeCursor, toNumberPage, toPage } from '../common/pagination.js';
import { API_CONFIG, type ApiConfig, judgeIdentity } from '../config/config.js';
import { EvaluationQueue } from './evaluation.queue.js';
import { RunsRepository } from './runs.repository.js';
import { compileSafeRegex } from './safe-regex.js';

type RunParams = z.infer<typeof evaluationRunParamsSchema>;

@ApiTags('evaluations')
@ProjectScoped()
@Controller('v1/evaluation-runs')
export class EvaluationsController {
  constructor(
    private readonly runs: RunsRepository,
    private readonly queue: EvaluationQueue,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  @Put(':runId')
  @ApiOperation({
    summary: 'Create an evaluation run',
    description:
      'The ID is chosen by the client, so the request can be repeated safely. Run the variant on ' +
      'every item of the dataset version, submit the results, then finish the run.',
  })
  @ApiResponse({ status: 200, standardSchema: evaluationRunDetailSchema })
  @ApiResponse({ status: 201, standardSchema: evaluationRunDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  async create(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
    @Body({ schema: evaluationRunInputSchema }) body: EvaluationRunInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EvaluationRunDetail> {
    requireUsablePatterns(body);
    const judge = judgeIdentity(this.config);
    const { run, created } = await this.runs.create(projectId, runId, body, judge);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return run;
  }

  @Get()
  @ApiOperation({ summary: 'List evaluation runs, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(evaluationRunSchema) })
  async list(
    @CurrentProject() projectId: ProjectId,
    @Query({ schema: evaluationRunListQuerySchema }) query: EvaluationRunListQuery,
  ): Promise<Page<EvaluationRun>> {
    const { limit, cursor, datasetId } = query;
    const after = cursor === undefined ? undefined : decodeCursor(cursor, clientId);
    const rows = await this.runs.list(projectId, datasetId, limit + 1, after);
    return toPage(rows, limit, creationPosition);
  }

  @Get(':runId')
  @ApiOperation({ summary: 'Get a run with its progress and the summary of each scorer' })
  @ApiResponse({ status: 200, standardSchema: evaluationRunDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  get(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
  ): Promise<EvaluationRunDetail> {
    return this.runs.get(projectId, runId);
  }

  @Post(':runId/results')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Submit what the variant produced for some items',
    description:
      'Scoring happens in the background. Sending the same results again changes nothing; ' +
      'sending a different result for an item that has one is an error.',
  })
  @ApiResponse({ status: 202, standardSchema: resultsAcceptedSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  async addResults(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
    @Body({ schema: evaluationResultsInputSchema }) body: EvaluationResultsInput,
  ): Promise<ResultsAccepted> {
    const accepted = await this.runs.addResults(projectId, runId, body);
    await this.queue.notify({ projectId, runId });
    return accepted;
  }

  @Get(':runId/results')
  @ApiOperation({
    summary: 'List the items of a run with their outputs and scores',
    description: 'Items without a result are listed too, with the status "missing".',
  })
  @ApiResponse({ status: 200, standardSchema: pageSchema(evaluationResultSchema) })
  async listResults(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
    @Query({ schema: evaluationResultListQuerySchema }) query: EvaluationResultListQuery,
  ): Promise<Page<EvaluationResult>> {
    const rows = await this.runs.listResults(projectId, runId, query, query.limit + 1);
    return toNumberPage(rows, query.limit, (row) => row.position);
  }

  @Post(':runId/finish')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop taking results. Items without one stay visible as missing.' })
  @ApiResponse({ status: 200, standardSchema: evaluationRunDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  finish(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
  ): Promise<EvaluationRunDetail> {
    return this.runs.finish(projectId, runId);
  }

  @Post(':runId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop a run. Scores that are still pending are skipped.' })
  @ApiResponse({ status: 200, standardSchema: evaluationRunDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  cancel(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
  ): Promise<EvaluationRunDetail> {
    return this.runs.cancel(projectId, runId);
  }
}

/** Reports a bad pattern now instead of as an error on every item later. */
function requireUsablePatterns({ scorers }: EvaluationRunInput): void {
  const details = scorers.flatMap((scorer, index) => {
    if (scorer.type !== 'regex') return [];
    try {
      compileSafeRegex(scorer.pattern, scorer);
      return [];
    } catch (error) {
      const message = error instanceof Error ? error.message : 'is not valid';
      return [{ path: `scorers.${index}.pattern`, message }];
    }
  });
  if (details.length > 0) {
    throw new ApiError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Unusable pattern', {
      details,
    });
  }
}
