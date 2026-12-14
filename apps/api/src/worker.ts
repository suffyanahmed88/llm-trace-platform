import { loadWorkerConfig } from './config/config.js';
import { startWorker } from './worker.module.js';

await startWorker(loadWorkerConfig(process.env));
