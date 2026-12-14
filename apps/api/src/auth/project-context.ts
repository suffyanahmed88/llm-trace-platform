import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';
import { type z } from 'zod';

/**
 * The ID of an authenticated project. Every tenant-scoped query takes this type rather than a
 * string, so an ID copied from a request body or path does not compile.
 */
export type ProjectId = string & z.$brand<'ProjectId'>;

export interface ProjectContext {
  projectId: ProjectId;
  apiKeyId: string;
}

const contexts = new WeakMap<Request, ProjectContext>();

export const setProjectContext = (req: Request, context: ProjectContext): void => {
  contexts.set(req, context);
};

export function getProjectContext(req: Request): ProjectContext {
  const context = contexts.get(req);
  if (context === undefined) {
    throw new Error('Project context requested on a route without API key authentication');
  }
  return context;
}

/** Injects the ID of the project that owns the API key used for this request. */
export const CurrentProject = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  return getProjectContext(ctx.switchToHttp().getRequest<Request>()).projectId;
});
