import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type Request } from 'express';
import { ProjectScoped } from '../auth/access.js';
import { CurrentProject, type ProjectId } from '../auth/principal.js';
import { errorResponseSchema } from '../common/errors.js';
import { getRequestId } from '../common/request-id.js';
import { IngestQueue } from './ingest.queue.js';
import {
  type IngestAccepted,
  ingestAcceptedSchema,
  type IngestBatch,
  ingestBatchSchema,
} from './ingest.schemas.js';

@ApiTags('ingest')
@ProjectScoped()
@Controller('v1/ingest')
export class IngestController {
  constructor(private readonly queue: IngestQueue) {}

  @Post()
  @HttpCode(202)
  @ApiOperation({
    summary: 'Queue a batch of traces and spans',
    description:
      'A batch is accepted or rejected as a whole. 202 means it is queued, not yet queryable. ' +
      'Retry on 429, 5xx or a timeout: sending the same IDs again never creates duplicates.',
  })
  @ApiResponse({ status: 202, standardSchema: ingestAcceptedSchema })
  @ApiResponse({ status: 413, standardSchema: errorResponseSchema })
  @ApiResponse({ status: 503, standardSchema: errorResponseSchema })
  async ingest(
    @CurrentProject() projectId: ProjectId,
    @Body({ schema: ingestBatchSchema }) batch: IngestBatch,
    @Req() req: Request,
  ): Promise<IngestAccepted> {
    const batchId = await this.queue.add({ projectId, requestId: getRequestId(req), batch });
    return { batchId, traces: batch.traces.length, spans: batch.spans.length };
  }
}
