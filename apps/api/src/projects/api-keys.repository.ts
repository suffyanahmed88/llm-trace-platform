import { Injectable } from '@nestjs/common';
import { type GeneratedApiKey } from '../auth/api-key.js';
import { type ProjectContext, type ProjectId } from '../auth/project-context.js';
import { type Position } from '../common/pagination.js';
import { Database } from '../database/database.js';
import { type ApiKey } from './projects.schemas.js';

const COLUMNS = `
  id, name, display_prefix AS "displayPrefix", created_at AS "createdAt",
  last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"`;

@Injectable()
export class ApiKeysRepository {
  constructor(private readonly db: Database) {}

  /**
   * Resolves a key on every request instead of caching it, so that revocation takes effect
   * immediately. `last_used_at` is written at most once a minute per key.
   */
  async authenticate(hash: Buffer): Promise<ProjectContext | undefined> {
    const { rows } = await this.db.query<{ id: string; projectId: ProjectId; stale: boolean }>(
      `SELECT id, project_id AS "projectId",
              (last_used_at IS NULL OR last_used_at < now() - interval '1 minute') AS stale
         FROM api_keys
        WHERE key_hash = $1 AND revoked_at IS NULL`,
      [hash],
    );
    const key = rows[0];
    if (key === undefined) return undefined;
    if (key.stale) {
      await this.db.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [key.id]);
    }
    return { projectId: key.projectId, apiKeyId: key.id };
  }

  /** Returns undefined when the project does not exist. */
  async create(projectId: string, name: string, key: GeneratedApiKey): Promise<ApiKey | undefined> {
    const { rows } = await this.db.query<ApiKey>(
      `INSERT INTO api_keys (project_id, name, display_prefix, key_hash)
       SELECT id, $2, $3, $4 FROM projects WHERE id = $1
       RETURNING ${COLUMNS}`,
      [projectId, name, key.displayPrefix, key.hash],
    );
    return rows[0];
  }

  async list(projectId: string, limit: number, after?: Position): Promise<ApiKey[]> {
    const { rows } = await this.db.query<ApiKey>(
      `SELECT ${COLUMNS}
         FROM api_keys
        WHERE project_id = $1
          AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [projectId, after?.at, after?.id, limit],
    );
    return rows;
  }

  /** Idempotent: revoking again keeps the original time. Returns false if the key is unknown. */
  async revoke(projectId: string, keyId: string): Promise<boolean> {
    const { rows } = await this.db.query(
      `UPDATE api_keys SET revoked_at = coalesce(revoked_at, now())
        WHERE project_id = $1 AND id = $2
        RETURNING id`,
      [projectId, keyId],
    );
    return rows.length > 0;
  }
}
