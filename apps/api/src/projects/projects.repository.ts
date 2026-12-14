import { type Project } from '@llm-trace/contracts';
import { Injectable } from '@nestjs/common';
import { type Position } from '../common/pagination.js';
import { Database } from '../database/database.js';

const COLUMNS = 'id, name, created_at AS "createdAt"';

@Injectable()
export class ProjectsRepository {
  constructor(private readonly db: Database) {}

  async create(name: string): Promise<Project> {
    const { rows } = await this.db.query<Project>(
      `INSERT INTO projects (name) VALUES ($1) RETURNING ${COLUMNS}`,
      [name],
    );
    const project = rows[0];
    if (project === undefined) throw new Error('INSERT returned no row');
    return project;
  }

  async find(projectId: string): Promise<Project | undefined> {
    const { rows } = await this.db.query<Project>(`SELECT ${COLUMNS} FROM projects WHERE id = $1`, [
      projectId,
    ]);
    return rows[0];
  }

  async list(limit: number, after?: Position): Promise<Project[]> {
    const { rows } = await this.db.query<Project>(
      `SELECT ${COLUMNS}
         FROM projects
        WHERE $1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid)
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [after?.at, after?.id, limit],
    );
    return rows;
  }
}
