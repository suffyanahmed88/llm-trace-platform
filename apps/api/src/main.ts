import { createApp } from './app.js';
import { loadApiConfig } from './config/config.js';

const config = loadApiConfig(process.env);
const app = await createApp(config);
await app.listen(config.PORT);
