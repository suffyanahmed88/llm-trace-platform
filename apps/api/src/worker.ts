import { loadWorkerConfig } from './config/config.js';
import { createWorker } from './worker.module.js';

const config = loadWorkerConfig(process.env);
const app = await createWorker(config);
await app.listen(config.WORKER_PORT);
