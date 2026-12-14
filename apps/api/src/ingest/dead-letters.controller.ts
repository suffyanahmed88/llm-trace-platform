import { Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin } from '../auth/access.js';
import { errorResponseSchema, notFound } from '../common/errors.js';
import { IngestQueue } from './ingest.queue.js';

const batchIdSchema = z.uuid();

// Low maximum: Redis returns each batch with its full payload.
const querySchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(50).default(20) });

const deadLettersSchema = z.object({
  total: z.int(),
  data: z.array(
    z.object({
      batchId: z.string(),
      projectId: z.string(),
      requestId: z.string(),
      traces: z.int(),
      spans: z.int(),
      attempts: z.int(),
      error: z.string(),
      failedAt: z.iso.datetime().nullable(),
    }),
  ),
});

@ApiTags('admin')
@Admin()
@Controller('v1/admin/dead-letters')
export class DeadLettersController {
  constructor(private readonly queue: IngestQueue) {}

  /** Describes batches without their content, which belongs to the project and not the operator. */
  @Get()
  @ApiOperation({ summary: 'List the most recent batches that could not be stored' })
  @ApiResponse({ status: 200, standardSchema: deadLettersSchema })
  async list(
    @Query({ schema: querySchema }) query: z.infer<typeof querySchema>,
  ): Promise<z.infer<typeof deadLettersSchema>> {
    const { total, jobs } = await this.queue.deadLetters(query.limit);
    return {
      total,
      data: jobs.map((job) => ({
        batchId: job.id ?? '',
        projectId: job.data.projectId,
        requestId: job.data.requestId,
        traces: job.data.batch.traces.length,
        spans: job.data.batch.spans.length,
        attempts: job.attemptsMade,
        error: job.failedReason,
        failedAt: job.finishedOn === undefined ? null : new Date(job.finishedOn).toISOString(),
      })),
    };
  }

  @Post(':batchId/retry')
  @HttpCode(202)
  @ApiOperation({ summary: 'Queue a dead letter again' })
  @ApiResponse({ status: 202 })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async retry(@Param('batchId', { schema: batchIdSchema }) batchId: string): Promise<void> {
    if (!(await this.queue.retryDeadLetter(batchId))) throw notFound('Dead letter');
  }

  @Delete(':batchId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a dead letter and its data' })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 404, standardSchema: errorResponseSchema })
  async discard(@Param('batchId', { schema: batchIdSchema }) batchId: string): Promise<void> {
    if (!(await this.queue.discardDeadLetter(batchId))) throw notFound('Dead letter');
  }
}
