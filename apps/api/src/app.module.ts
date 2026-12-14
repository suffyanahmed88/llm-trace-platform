import {
  type DynamicModule,
  Inject,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { json } from 'express';
import { ErrorFilter, validationPipe } from './common/errors.js';
import { API_CONFIG, type ApiConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { HealthController } from './health/health.controller.js';

@Module({})
export class AppModule implements NestModule {
  constructor(@Inject(API_CONFIG) private readonly config: ApiConfig) {}

  static register(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.register(config)],
      controllers: [HealthController],
      providers: [
        { provide: API_CONFIG, useValue: config },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_PIPE, useFactory: validationPipe },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    // Parsed here rather than by Nest's built-in parser so that rejected bodies are logged too.
    consumer.apply(json({ limit: this.config.MAX_BODY_BYTES })).forRoutes('{*path}');
  }
}
