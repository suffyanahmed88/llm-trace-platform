import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request, type Response } from 'express';
import { ApiError } from '../common/errors.js';
import { API_CONFIG, type ApiConfig } from '../config/config.js';
import { ApiKeysRepository } from '../projects/api-keys.repository.js';
import { ACCESS_KEY, type Access } from './access.js';
import { isWellFormedApiKey, sha256 } from './api-key.js';
import { setPrincipal } from './principal.js';

/** Global guard. A route that declares nothing requires a project API key. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly adminTokenHash: Buffer;

  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeysRepository,
    @Inject(API_CONFIG) config: ApiConfig,
  ) {
    this.adminTokenHash = sha256(config.ADMIN_TOKEN);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (access === 'public') return true;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

    const authenticated =
      token !== undefined &&
      (access === 'admin'
        ? this.authenticateAdmin(req, token)
        : await this.authenticateProject(req, token));

    if (!authenticated) {
      http.getResponse<Response>().setHeader('www-authenticate', 'Bearer');
      // Deliberately the same answer for missing, malformed, unknown and revoked credentials.
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        'unauthorized',
        'Missing or invalid bearer credentials',
      );
    }
    return true;
  }

  private authenticateAdmin(req: Request, token: string): boolean {
    // Hashing first gives timingSafeEqual the equal-length inputs it requires.
    if (!timingSafeEqual(sha256(token), this.adminTokenHash)) return false;
    setPrincipal(req, { kind: 'admin' });
    return true;
  }

  private async authenticateProject(req: Request, key: string): Promise<boolean> {
    if (!isWellFormedApiKey(key)) return false;
    const context = await this.apiKeys.authenticate(sha256(key));
    if (context === undefined) return false;
    setPrincipal(req, { kind: 'project', ...context });
    return true;
  }
}
