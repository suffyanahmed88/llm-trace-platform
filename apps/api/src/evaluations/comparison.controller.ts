import {
  type ComparedItem,
  type ComparedItemListQuery,
  comparedItemListQuerySchema,
  comparedItemSchema,
  type Comparison,
  type ComparisonQuery,
  comparisonQuerySchema,
  comparisonSchema,
  evaluationRunParamsSchema,
  type Page,
  pageSchema,
} from '@llm-trace/contracts';
import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type z } from 'zod';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { errorResponseSchema } from '../common/errors.js';
import { toNumberPage } from '../common/pagination.js';
import { ComparisonRepository } from './comparison.repository.js';

type RunParams = z.infer<typeof evaluationRunParamsSchema>;

@ApiTags('evaluations')
@ProjectScoped()
@Controller('v1/evaluation-runs/:runId/comparison')
export class ComparisonController {
  constructor(private readonly comparisons: ComparisonRepository) {}

  @Get()
  @ApiOperation({
    summary: 'Compare a run with a baseline on the same dataset version',
    description:
      'Items are paired. The result names a difference only if the changed items support it, and ' +
      'counts the items that cannot be compared.',
  })
  @ApiResponse({ status: 200, standardSchema: comparisonSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  compare(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
    @Query({ schema: comparisonQuerySchema }) { baseline }: ComparisonQuery,
  ): Promise<Comparison> {
    return this.comparisons.compare(projectId, runId, baseline);
  }

  @Get('items')
  @ApiOperation({ summary: 'List the items of a comparison for one scorer, with both outputs' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(comparedItemSchema) })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  async listItems(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: evaluationRunParamsSchema }) { runId }: RunParams,
    @Query({ schema: comparedItemListQuerySchema }) query: ComparedItemListQuery,
  ): Promise<Page<ComparedItem>> {
    const rows = await this.comparisons.listItems(projectId, runId, query, query.limit + 1);
    return toNumberPage(rows, query.limit, (row) => row.position);
  }
}
