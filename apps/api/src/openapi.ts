import { type INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

/** The request and response schemas come from the same Zod schemas that validate requests. */
export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('LLM Trace Platform API')
    .setVersion('0.1.0')
    .addBearerAuth({ type: 'http', description: 'Project API key (ltp_...)' }, 'project')
    .addBearerAuth({ type: 'http', description: 'Operator token (ADMIN_TOKEN)' }, 'admin')
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Serves Swagger UI at /docs and the document at /docs-json. Both are public by design. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup('docs', app, () => createOpenApiDocument(app));
}
