import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse } from '@nestjs/swagger';
import { errorResponseSchema } from '../common/errors.js';

export type Access = 'public' | 'admin';

export const ACCESS_KEY = 'access';

/** Opts a controller out of authentication. Without `Public` or `Admin`, an API key is required. */
export const Public = () => SetMetadata(ACCESS_KEY, 'public' satisfies Access);

/** Requires the operator's admin token instead of a project API key. */
export const Admin = () =>
  applyDecorators(
    SetMetadata(ACCESS_KEY, 'admin' satisfies Access),
    ApiBearerAuth('admin'),
    ...commonErrors(),
  );

/** Documents the default: a project API key. Enforcement does not depend on this decorator. */
export const ProjectScoped = () => applyDecorators(ApiBearerAuth('project'), ...commonErrors());

const commonErrors = () =>
  ([400, 401, 429] as const).map((status) =>
    ApiResponse({ status, standardSchema: errorResponseSchema }),
  );
