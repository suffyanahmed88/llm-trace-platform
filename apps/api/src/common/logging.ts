import { type Params } from 'nestjs-pino';
import { DatabaseError } from 'pg';

/**
 * One JSON line per request, carrying the request ID. Headers, query strings and bodies are never
 * logged: they hold API keys, user identifiers and prompt content.
 */
export function loggerOptions(level: string): Params {
  return {
    pinoHttp: {
      level,
      // Assigned by the requestId middleware, which runs first.
      genReqId: (req) => req.id,
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?', 1)[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        err: describeError,
      },
      wrapSerializers: false,
      customLogLevel: (req, res, error) => {
        if (error !== undefined || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        // Probes arrive every few seconds; only a failing one is worth a line.
        return req.url?.startsWith('/health/') === true ? 'silent' : 'info';
      },
    },
  };
}

export interface ErrorDescription {
  type: string;
  message: string;
  code?: string | undefined;
  constraint?: string | undefined;
  table?: string | undefined;
  stack?: string | undefined;
}

/**
 * Describes an error without leaking row data. Postgres quotes offending values in `message` and
 * whole rows in `detail`, and those rows contain prompts and completions.
 */
export function describeError(error: unknown): ErrorDescription {
  if (error instanceof DatabaseError) {
    const constraint = error.constraint === undefined ? '' : ` (${error.constraint})`;
    return {
      type: 'DatabaseError',
      message: `Postgres error ${error.code ?? 'unknown'}${constraint}`,
      code: error.code,
      constraint: error.constraint,
      table: error.table,
      stack: stackFrames(error),
    };
  }
  if (error instanceof Error) {
    return {
      type: error.name,
      message: error.message,
      code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
      stack: stackFrames(error),
    };
  }
  return { type: typeof error, message: 'Non-error value thrown' };
}

/** The stack without its first lines, which repeat the message. */
function stackFrames(error: Error): string | undefined {
  return error.stack
    ?.split('\n')
    .filter((line) => line.startsWith('    at '))
    .join('\n');
}
