import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type z } from 'zod';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { errorResponseSchema, notFound } from '../common/errors.js';
import { decodeCursor, type Page, pageSchema, toPage } from '../common/pagination.js';
import { clientId } from '../ingest/ingest.schemas.js';
import { buildSpanTree } from './span-tree.js';
import { TracesRepository } from './traces.repository.js';
import {
  type SpanDetail,
  spanDetailSchema,
  spanParamsSchema,
  type TraceDetail,
  traceDetailSchema,
  type TraceListQuery,
  traceListQuerySchema,
  traceParamsSchema,
  type TraceSummary,
  traceSummarySchema,
} from './traces.schemas.js';

const MAX_SPANS_IN_DETAIL = 1_000;

@ApiTags('traces')
@ProjectScoped()
@Controller('v1/traces')
export class TracesController {
  constructor(private readonly traces: TracesRepository) {}

  @Get()
  @ApiOperation({ summary: 'List traces, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(traceSummarySchema) })
  async list(
    @CurrentProject() projectId: ProjectId,
    @Query({ schema: traceListQuerySchema }) query: TraceListQuery,
  ): Promise<Page<TraceSummary>> {
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, clientId);
    const rows = await this.traces.list(projectId, { ...query, limit: query.limit + 1 }, after);
    return toPage(rows, query.limit, (trace) => ({ at: trace.startedAt, id: trace.id }));
  }

  @Get(':traceId')
  @ApiOperation({
    summary: 'Get a trace with its span tree',
    description: 'Spans come without input, output and metadata; fetch a single span for those.',
  })
  @ApiResponse({ status: 200, standardSchema: traceDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async get(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: traceParamsSchema }) { traceId }: z.infer<typeof traceParamsSchema>,
  ): Promise<TraceDetail> {
    const [trace, spans] = await Promise.all([
      this.traces.find(projectId, traceId),
      this.traces.listSpans(projectId, traceId, MAX_SPANS_IN_DETAIL + 1),
    ]);
    if (trace === undefined) throw notFound('Trace');
    return {
      ...trace,
      spansTruncated: spans.length > MAX_SPANS_IN_DETAIL,
      spans: buildSpanTree(spans.slice(0, MAX_SPANS_IN_DETAIL)),
    };
  }

  @Get(':traceId/spans/:spanId')
  @ApiOperation({ summary: 'Get a span with its input, output and metadata' })
  @ApiResponse({ status: 200, standardSchema: spanDetailSchema })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async getSpan(
    @CurrentProject() projectId: ProjectId,
    @Param({ schema: spanParamsSchema }) params: z.infer<typeof spanParamsSchema>,
  ): Promise<SpanDetail> {
    const span = await this.traces.findSpan(projectId, params.traceId, params.spanId);
    if (span === undefined) throw notFound('Span');
    return span;
  }
}
