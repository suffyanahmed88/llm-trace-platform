import { Injectable } from '@nestjs/common';
import { type Position } from '../common/pagination.js';
import { Database } from '../database/database.js';
import { type CreatePrice, type Price } from './prices.schemas.js';

const COLUMNS = `
  id, model, trim_scale(input_usd_per_million) AS "inputUsdPerMillion",
  trim_scale(output_usd_per_million) AS "outputUsdPerMillion",
  effective_from AS "effectiveFrom", created_at AS "createdAt"`;

@Injectable()
export class PricesRepository {
  constructor(private readonly db: Database) {}

  /** Returns undefined if the model already has a price from that exact time. */
  async create(price: CreatePrice): Promise<Price | undefined> {
    const { rows } = await this.db.query<Price>(
      `INSERT INTO model_prices
         (model, input_usd_per_million, output_usd_per_million, effective_from)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (model, effective_from) DO NOTHING
       RETURNING ${COLUMNS}`,
      [price.model, price.inputUsdPerMillion, price.outputUsdPerMillion, price.effectiveFrom],
    );
    return rows[0];
  }

  async list(limit: number, after?: Position): Promise<Price[]> {
    const { rows } = await this.db.query<Price>(
      `SELECT ${COLUMNS}
         FROM model_prices
        WHERE $1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid)
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [after?.at, after?.id, limit],
    );
    return rows;
  }
}
