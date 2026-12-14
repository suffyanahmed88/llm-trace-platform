import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { loadCoreConfig } from './config/config.js';
import { Database } from './database/database.js';
import { PricesRepository } from './prices/prices.repository.js';
import { createPriceSchema } from './prices/prices.schemas.js';

const file = await readFile(join(import.meta.dirname, '..', 'sample-prices.json'), 'utf8');
const { prices } = z.object({ prices: z.array(createPriceSchema) }).parse(JSON.parse(file));

const db = new Database(loadCoreConfig(process.env));
try {
  const repository = new PricesRepository(db);
  for (const price of prices) {
    const created = await repository.create(price);
    console.log(`${price.model}: ${created ? 'added' : 'already present'}`);
  }
} finally {
  await db.onApplicationShutdown();
}
