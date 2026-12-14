import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { getRequestId } from './request-id.js';

const errorDetailSchema = z.object({ path: z.string(), message: z.string() });

/** The body of every non-2xx response. */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    details: z.array(errorDetailSchema).optional(),
  }),
});

export type ErrorDetail = z.infer<typeof errorDetailSchema>;
type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** An error whose code and message are safe and useful to show to the client. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly extra: { details?: ErrorDetail[]; retryAfterSeconds?: number } = {},
  ) {
    super(message, status);
  }
}

export const notFound = (what: string) =>
  new ApiError(HttpStatus.NOT_FOUND, 'not_found', `${what} not found`);

/** What Postgres reports when statement_timeout ends a query. */
const QUERY_CANCELED = '57014';

const MAX_DETAILS = 20;

export const validationPipe = () =>
  new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new ApiError(
        HttpStatus.BAD_REQUEST,
        'validation_failed',
        `Request validation failed with ${issues.length} issue(s)`,
        {
          details: issues.slice(0, MAX_DETAILS).map((issue) => ({
            path: (issue.path ?? [])
              .map((segment) => String(typeof segment === 'object' ? segment.key : segment))
              .join('.'),
            message: issue.message,
          })),
        },
      ),
  });

const CODE_BY_STATUS: Partial<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'bad_request',
  [HttpStatus.NOT_FOUND]: 'not_found',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'payload_too_large',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'unsupported_media_type',
};

/** Renders every failure in the same shape and keeps internal details out of responses. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const requestId = getRequestId(http.getRequest<Request>());
    const { status, code, message, details, retryAfterSeconds } = describe(exception);

    if (status >= 500 && !(exception instanceof ApiError)) {
      this.logger.error({ err: exception, requestId, code }, 'Request failed');
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    if (retryAfterSeconds !== undefined) res.setHeader('retry-after', retryAfterSeconds);
    const body: ErrorResponse = {
      error: { code, message, requestId, ...(details && { details }) },
    };
    res.status(status).json(body);
  }
}

interface ClientError {
  status: number;
  code: string;
  message: string;
  details?: ErrorDetail[];
  retryAfterSeconds?: number;
}

function describe(exception: unknown): ClientError {
  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      ...exception.extra,
    };
  }
  if (exception instanceof DatabaseError && exception.code === QUERY_CANCELED) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: 'query_timeout',
      message: 'The query took too long; use narrower filters or a shorter time range',
    };
  }
  const status = clientErrorStatus(exception);
  if (status !== undefined && exception instanceof Error) {
    return { status, code: CODE_BY_STATUS[status] ?? 'request_error', message: exception.message };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'internal_error',
    message: 'An unexpected error occurred',
  };
}

/** Nest exceptions and body-parser errors both carry a 4xx status and a client-safe message. */
function clientErrorStatus(exception: unknown): number | undefined {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return status < 500 ? status : undefined;
  }
  const status = (exception as { status?: unknown } | null | undefined)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}
