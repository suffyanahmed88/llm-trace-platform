import { loadCoreConfig } from './config/config.js';
import { migrate } from './database/migrations.js';

const applied = await migrate(loadCoreConfig(process.env).DATABASE_URL);
console.log(applied.length > 0 ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
