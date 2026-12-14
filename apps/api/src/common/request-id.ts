import { randomUUID } from 'node:crypto';
import { type NextFunction, type Request, type Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

// Restrictive on purpose: the value is echoed in a header and written to logs.
const ACCEPTED_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Keeps a well-formed caller-supplied request ID, otherwise generates one, and echoes it back. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const supplied = req.header(REQUEST_ID_HEADER);
  req.id = supplied !== undefined && ACCEPTED_ID.test(supplied) ? supplied : randomUUID();
  res.setHeader(REQUEST_ID_HEADER, req.id);
  next();
}

/** pino-http types `req.id` loosely; the middleware above always stores a string. */
export const getRequestId = (req: Request): string => req.id as string;
