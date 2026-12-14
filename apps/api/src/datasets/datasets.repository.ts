import {
  type Dataset,
  type DatasetItem,
  type DatasetItemInput,
  type DatasetVersion,
  type DatasetVersionInput,
  type ItemFromSpan,
  jsonBytes,
  MAX_DATASET_ITEMS,
  MAX_ITEM_BYTES,
} from '@llm-trace/contracts';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { contentHash } from '../common/content-hash.js';
import { ApiError, notFound } from '../common/errors.js';
import { type Position } from '../common/pagination.js';
import { Database, type Queryable, single } from '../database/database.js';

const VERSION_COLUMNS = `
  dataset_id AS "datasetId", version, item_count AS "itemCount", description,
  created_at AS "createdAt"`;

const DATASETS = `
  SELECT d.id, latest.version AS "latestVersion", latest.item_count AS "itemCount",
         d.created_at AS "createdAt", latest.created_at AS "updatedAt"
    FROM datasets d
   CROSS JOIN LATERAL (
     SELECT version, item_count, created_at
       FROM dataset_versions v
      WHERE v.project_id = d.project_id AND v.dataset_id = d.id
      ORDER BY version DESC
      LIMIT 1
   ) latest`;

interface ItemToStore extends DatasetItemInput {
  position: number;
  sourceTraceId?: string;
  sourceSpanId?: string;
}

interface LatestVersion {
  version: number;
  contentHash: Buffer;
}

@Injectable()
export class DatasetsRepository {
  constructor(private readonly db: Database) {}

  async list(projectId: ProjectId, limit: number, after?: Position): Promise<Dataset[]> {
    const { rows } = await this.db.query<Dataset>(
      `${DATASETS}
        WHERE d.project_id = $1
          AND ($2::timestamptz IS NULL OR (d.created_at, d.id) < ($2, $3))
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT $4`,
      [projectId, after?.at, after?.id, limit],
    );
    return rows;
  }

  async find(projectId: ProjectId, datasetId: string): Promise<Dataset | undefined> {
    const { rows } = await this.db.query<Dataset>(
      `${DATASETS} WHERE d.project_id = $1 AND d.id = $2`,
      [projectId, datasetId],
    );
    return rows[0];
  }

  /** Newest first, starting below the version `before`. */
  async listVersions(
    projectId: ProjectId,
    datasetId: string,
    limit: number,
    before?: number,
  ): Promise<DatasetVersion[]> {
    const { rows } = await this.db.query<DatasetVersion>(
      `SELECT ${VERSION_COLUMNS}
         FROM dataset_versions
        WHERE project_id = $1 AND dataset_id = $2 AND ($3::integer IS NULL OR version < $3)
        ORDER BY version DESC
        LIMIT $4`,
      [projectId, datasetId, before, limit],
    );
    return rows;
  }

  async findVersion(
    projectId: ProjectId,
    datasetId: string,
    version: number,
  ): Promise<DatasetVersion | undefined> {
    return selectVersion(this.db, projectId, datasetId, version);
  }

  async listItems(
    projectId: ProjectId,
    datasetId: string,
    version: number,
    limit: number,
    after = -1,
  ): Promise<DatasetItem[]> {
    const { rows } = await this.db.query<DatasetItem>(
      `SELECT key, position, input, expected, metadata,
              CASE WHEN source_trace_id IS NOT NULL THEN
                jsonb_build_object('traceId', source_trace_id, 'spanId', source_span_id)
              END AS source
         FROM dataset_items
        WHERE project_id = $1 AND dataset_id = $2 AND version = $3 AND position > $4
        ORDER BY position
        LIMIT $5`,
      [projectId, datasetId, version, after, limit],
    );
    return rows;
  }

  /**
   * Publishes the items as the next version, and creates the dataset with its first one. If they
   * are the same as the latest version's, that version is returned, so a repeated request or a CI
   * job that always sends its dataset creates nothing.
   */
  async publish(
    projectId: ProjectId,
    datasetId: string,
    { items, description }: DatasetVersionInput,
  ): Promise<{ version: DatasetVersion; created: boolean }> {
    const toStore = items.map((item, position) => ({ ...item, position }));
    const hash = versionHash(toStore.map(itemHash));
    return this.db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO datasets (project_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [projectId, datasetId],
      );
      const latest = await lockLatestVersion(tx, projectId, datasetId);
      if (latest?.contentHash.equals(hash) === true) {
        const version = await selectVersion(tx, projectId, datasetId, latest.version);
        if (version !== undefined) return { version, created: false };
      }
      const next = (latest?.version ?? 0) + 1;
      const version = await insertVersion(tx, {
        projectId,
        datasetId,
        version: next,
        itemCount: items.length,
        hash,
        description,
      });
      await insertItems(tx, projectId, datasetId, next, toStore);
      return { version, created: true };
    });
  }

  /** Publishes the latest version plus one item that is taken from a recorded span. */
  async addItemFromSpan(
    projectId: ProjectId,
    datasetId: string,
    { traceId, spanId, key = spanId, expected }: ItemFromSpan,
  ): Promise<DatasetVersion> {
    return this.db.transaction(async (tx) => {
      const latest = await lockLatestVersion(tx, projectId, datasetId);
      if (latest === undefined) throw notFound('Dataset');

      const spans = await tx.query<{ name: string; input: unknown; output: unknown }>(
        `SELECT name, input, output FROM spans
          WHERE project_id = $1 AND trace_id = $2 AND id = $3`,
        [projectId, traceId, spanId],
      );
      const span = spans.rows[0];
      if (span === undefined) throw notFound('Span');
      if (span.input == null) throw conflict('span_without_input', 'The span has no input');

      const existing = await tx.query<{ key: string; contentHash: Buffer }>(
        `SELECT key, content_hash AS "contentHash" FROM dataset_items
          WHERE project_id = $1 AND dataset_id = $2 AND version = $3
          ORDER BY position`,
        [projectId, datasetId, latest.version],
      );
      if (existing.rows.some((item) => item.key === key)) {
        throw conflict('item_exists', 'The dataset already has an item with this key');
      }
      const position = existing.rows.length;
      if (position >= MAX_DATASET_ITEMS) {
        throw conflict('dataset_full', `A dataset has at most ${MAX_DATASET_ITEMS} items`);
      }
      const item: ItemToStore = {
        key,
        input: span.input,
        expected: expected ?? span.output,
        position,
        sourceTraceId: traceId,
        sourceSpanId: spanId,
      };
      if (jsonBytes(item) > MAX_ITEM_BYTES) {
        throw conflict('span_too_large', `An item has at most ${MAX_ITEM_BYTES} bytes`);
      }

      const next = latest.version + 1;
      const version = await insertVersion(tx, {
        projectId,
        datasetId,
        version: next,
        itemCount: position + 1,
        hash: versionHash([...existing.rows.map((row) => row.contentHash), itemHash(item)]),
        description: `Added ${key} from span "${span.name}"`,
      });
      await tx.query(
        `INSERT INTO dataset_items
           (project_id, dataset_id, version, key, position, input, expected, metadata,
            source_trace_id, source_span_id, content_hash)
         SELECT project_id, dataset_id, $4, key, position, input, expected, metadata,
                source_trace_id, source_span_id, content_hash
           FROM dataset_items
          WHERE project_id = $1 AND dataset_id = $2 AND version = $3`,
        [projectId, datasetId, latest.version, next],
      );
      await insertItems(tx, projectId, datasetId, next, [item]);
      return version;
    });
  }
}

const conflict = (code: string, message: string) =>
  new ApiError(HttpStatus.CONFLICT, code, message);

/** Positions are left out, because the hash of a version covers the order of its items. */
const itemHash = (item: ItemToStore): Buffer =>
  contentHash({ ...item, expected: item.expected ?? null, position: undefined });

const versionHash = (itemHashes: Buffer[]): Buffer =>
  contentHash(itemHashes.map((hash) => hash.toString('hex')));

async function selectVersion(
  db: Queryable,
  projectId: ProjectId,
  datasetId: string,
  version: number,
): Promise<DatasetVersion | undefined> {
  const { rows } = await db.query<DatasetVersion>(
    `SELECT ${VERSION_COLUMNS}
       FROM dataset_versions
      WHERE project_id = $1 AND dataset_id = $2 AND version = $3`,
    [projectId, datasetId, version],
  );
  return rows[0];
}

/** Locks the dataset, so that two requests cannot publish the same version number. */
async function lockLatestVersion(
  tx: Queryable,
  projectId: ProjectId,
  datasetId: string,
): Promise<LatestVersion | undefined> {
  await tx.query('SELECT FROM datasets WHERE project_id = $1 AND id = $2 FOR UPDATE', [
    projectId,
    datasetId,
  ]);
  const { rows } = await tx.query<LatestVersion>(
    `SELECT version, content_hash AS "contentHash"
       FROM dataset_versions
      WHERE project_id = $1 AND dataset_id = $2
      ORDER BY version DESC
      LIMIT 1`,
    [projectId, datasetId],
  );
  return rows[0];
}

interface NewVersion {
  projectId: ProjectId;
  datasetId: string;
  version: number;
  itemCount: number;
  hash: Buffer;
  description: string | undefined;
}

async function insertVersion(tx: Queryable, version: NewVersion): Promise<DatasetVersion> {
  const { rows } = await tx.query<DatasetVersion>(
    `INSERT INTO dataset_versions
       (project_id, dataset_id, version, item_count, content_hash, description)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${VERSION_COLUMNS}`,
    [
      version.projectId,
      version.datasetId,
      version.version,
      version.itemCount,
      version.hash,
      version.description,
    ],
  );
  return single(rows);
}

async function insertItems(
  tx: Queryable,
  projectId: ProjectId,
  datasetId: string,
  version: number,
  items: ItemToStore[],
): Promise<void> {
  const rows = items.map((item) => ({ ...item, hash: itemHash(item).toString('hex') }));
  await tx.query(
    `INSERT INTO dataset_items
       (project_id, dataset_id, version, key, position, input, expected, metadata,
        source_trace_id, source_span_id, content_hash)
     SELECT $1, $2, $3, r.key, r.position, r.input, r.expected, r.metadata,
            r."sourceTraceId", r."sourceSpanId", decode(r.hash, 'hex')
       FROM jsonb_to_recordset($4::jsonb) AS r(
         key text, position integer, input jsonb, expected jsonb, metadata jsonb,
         "sourceTraceId" text, "sourceSpanId" text, hash text)`,
    [projectId, datasetId, version, JSON.stringify(rows)],
  );
}
