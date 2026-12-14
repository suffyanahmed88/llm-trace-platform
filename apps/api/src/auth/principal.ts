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

export type Principal = { kind: 'admin' } | ({ kind: 'project' } & ProjectContext);

const principals = new WeakMap<Request, Principal>();

export const setPrincipal = (req: Request, principal: Principal): void => {
  principals.set(req, principal);
};

/** Undefined on public routes. */
export const getPrincipal = (req: Request): Principal | undefined => principals.get(req);

/** Injects the ID of the project that owns the API key used for this request. */
export const CurrentProject = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ProjectId => {
    const principal = getPrincipal(ctx.switchToHttp().getRequest<Request>());
    if (principal?.kind !== 'project') {
      throw new Error('CurrentProject used on a route without API key authentication');
    }
    return principal.projectId;
  },
);
