import { z } from 'zod';

const positiveInt = z.coerce.number().int().positive();

/** Settings shared by every process. */
const coreShape = {
  /** Defaults to the strict setting, so a forgotten variable cannot relax the secret checks. */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),

  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: positiveInt.default(5),

  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  /** Key prefix, so several environments (or test runs) can share one Redis instance. */
  REDIS_PREFIX: z.string().min(1).default('llmtrace'),
};

const workerShape = {
  ...coreShape,
  /** Batches stored in parallel. Each uses one database connection while it runs. */
  INGEST_CONCURRENCY: positiveInt.default(4),
  /** Serves the worker's health checks only. */
  WORKER_PORT: positiveInt.default(4110),
};

const apiShape = {
  ...coreShape,
  PORT: positiveInt.default(4100),
  ADMIN_TOKEN: z.string().min(32, 'must be at least 32 characters; see .env.example'),
  MAX_BODY_BYTES: positiveInt.default(1024 * 1024),
  /** Sustained requests per minute for one API key; also the largest burst. */
  RATE_LIMIT_PER_MINUTE: positiveInt.default(600),
  /** Attempts before a batch becomes a dead letter. */
  INGEST_MAX_ATTEMPTS: positiveInt.default(5),
  /** Delay before the first retry; it doubles each time, with jitter. */
  INGEST_RETRY_DELAY_MS: positiveInt.default(1_000),
  /** Batches waiting to be stored before ingest answers 503. */
  INGEST_MAX_BACKLOG: positiveInt.default(1_000),
  /** Comma-separated browser origins allowed to call the API. Empty means none. */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) => value.split(',').flatMap((origin) => origin.trim() || []))
    .pipe(z.array(z.url({ protocol: /^https?$/ }))),
};

type CoreEnv = z.infer<z.ZodObject<typeof coreShape>>;

/** The password in docker-compose.yml is public knowledge. */
const LOCAL_DATABASE_PASSWORD = 'llmtrace';

function requireRealSecrets(env: CoreEnv, ctx: z.RefinementCtx): void {
  if (env.NODE_ENV !== 'production') return;
  const { password } = new URL(env.DATABASE_URL);
  if (password === '' || password === LOCAL_DATABASE_PASSWORD) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'must not use a missing or local-development password in production',
    });
  }
  if (new URL(env.REDIS_URL).password === '') {
    ctx.addIssue({
      code: 'custom',
      path: ['REDIS_URL'],
      message: 'must include a password in production',
    });
  }
}

const coreSchema = z.object(coreShape).superRefine(requireRealSecrets);
const workerSchema = z.object(workerShape).superRefine(requireRealSecrets);
const apiSchema = z.object(apiShape).superRefine(requireRealSecrets);

export type CoreConfig = z.infer<typeof coreSchema>;
export type WorkerConfig = z.infer<typeof workerSchema>;
export type ApiConfig = z.infer<typeof apiSchema>;

export const CORE_CONFIG = Symbol('CORE_CONFIG');
export const WORKER_CONFIG = Symbol('WORKER_CONFIG');
export const API_CONFIG = Symbol('API_CONFIG');

type Env = Record<string, string | undefined>;

function parseEnv<T>(schema: z.ZodType<T>, env: Env): T {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Report names and reasons only: the offending value may be a secret.
    const problems = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${problems.join('\n')}`);
  }
  return result.data;
}

export const loadCoreConfig = (env: Env): CoreConfig => parseEnv(coreSchema, env);
export const loadWorkerConfig = (env: Env): WorkerConfig => parseEnv(workerSchema, env);
export const loadApiConfig = (env: Env): ApiConfig => parseEnv(apiSchema, env);
