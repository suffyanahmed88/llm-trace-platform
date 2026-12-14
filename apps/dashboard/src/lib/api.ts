import 'server-only';
import type {
  LlmMetrics,
  Page,
  Project,
  SpanDetail,
  TraceDetail,
  TraceSummary,
} from '@llm-trace/contracts';
import { redirect } from 'next/navigation';
import { loadConfig } from './config';
import { requireSession } from './session';

const TIMEOUT_MS = 20_000;

export type ApiFailure = 'unauthorized' | 'not_found' | 'invalid' | 'rate_limited' | 'unavailable';

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; failure: ApiFailure; message: string; requestId: string | null };

type Query = Record<string, string | undefined>;

const FAILURES: Partial<Record<number, ApiFailure>> = {
  400: 'invalid',
  401: 'unauthorized',
  404: 'not_found',
  429: 'rate_limited',
};

/** The only place that talks to the API. Expected failures are results, not exceptions. */
async function request<T>(apiKey: string, path: string, query: Query = {}): Promise<ApiResult<T>> {
  const url = new URL(loadConfig(process.env).apiUrl + path);
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${apiKey}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    if (response.ok) return { ok: true, data: body as T };
    return {
      ok: false,
      failure: FAILURES[response.status] ?? 'unavailable',
      message: errorMessage(body),
      requestId: response.headers.get('x-request-id'),
    };
  } catch (error) {
    console.error(`API request failed: GET ${path}:`, error instanceof Error ? error.message : '');
    return {
      ok: false,
      failure: 'unavailable',
      message: 'The API could not be reached.',
      requestId: null,
    };
  }
}

function errorMessage(body: unknown): string {
  const error = (
    body as { error?: { message?: string; details?: { path: string; message: string }[] } }
  ).error;
  const details = error?.details?.map((d) => `${d.path}: ${d.message}`).join('; ');
  return details ?? error?.message ?? 'The API returned an unexpected response.';
}

/** Uses the key of the signed-in session. A revoked key ends the session. */
async function get<T>(path: string, query?: Query): Promise<ApiResult<T>> {
  const { apiKey } = await requireSession();
  const result = await request<T>(apiKey, path, query);
  if (!result.ok && result.failure === 'unauthorized') redirect('/login?reason=rejected');
  return result;
}

const segment = encodeURIComponent;

export const findProject = (apiKey: string) => request<Project>(apiKey, '/v1/project');
export const listTraces = (query: Query) => get<Page<TraceSummary>>('/v1/traces', query);
export const getTrace = (id: string) => get<TraceDetail>(`/v1/traces/${segment(id)}`);
export const getSpan = (traceId: string, spanId: string) =>
  get<SpanDetail>(`/v1/traces/${segment(traceId)}/spans/${segment(spanId)}`);
export const getLlmMetrics = (query: Query) => get<LlmMetrics>('/v1/metrics/llm', query);
