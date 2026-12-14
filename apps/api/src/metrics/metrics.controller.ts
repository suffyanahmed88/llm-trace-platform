import {
  type LlmMetrics,
  type LlmMetricsQuery,
  llmMetricsQuerySchema,
  llmMetricsSchema,
} from '@llm-trace/contracts';
import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { ApiError } from '../common/errors.js';
import { MetricsRepository } from './metrics.repository.js';

/** Clients choose model names, so the number of models in a response has to be bounded too. */
const MAX_ROWS = 10_000;

@ApiTags('metrics')
@ProjectScoped()
@Controller('v1/metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsRepository) {}

  @Get('llm')
  @ApiOperation({ summary: 'Cost, tokens, latency and error rate by model and time bucket' })
  @ApiResponse({ status: 200, standardSchema: llmMetricsSchema })
  async llm(
    @CurrentProject() projectId: ProjectId,
    @Query({ schema: llmMetricsQuerySchema }) query: LlmMetricsQuery,
  ): Promise<LlmMetrics> {
    const rows = await this.metrics.llmStats(projectId, query, MAX_ROWS + 1);
    if (rows.length > MAX_ROWS) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'result_too_large',
        'Too many models and buckets; narrow the range, use a larger bucket or filter by model',
      );
    }
    const result: LlmMetrics = { totals: [], series: [] };
    for (const { bucketStart, ...stats } of rows) {
      if (bucketStart === null) result.totals.push(stats);
      else result.series.push({ bucketStart, ...stats });
    }
    return result;
  }
}
