import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { REQUEST_ID_HEADER, requestId } from './common/request-id.js';
import { type ApiConfig } from './config/config.js';
import { setupOpenApi } from './openapi.js';

/** Builds the HTTP application exactly as `main.ts` runs it; the tests use the same function. */
export async function createApp(config: ApiConfig): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), {
    bodyParser: false,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.use(requestId);
  app.use(helmet());
  app.enableCors({
    origin: config.CORS_ORIGINS,
    allowedHeaders: ['authorization', 'content-type', REQUEST_ID_HEADER],
    exposedHeaders: [
      REQUEST_ID_HEADER,
      'retry-after',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
    ],
  });
  setupOpenApi(app);
  app.enableShutdownHooks();
  return app;
}
