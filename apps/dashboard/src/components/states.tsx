import type { ReactNode } from 'react';
import type { ApiResult } from '@/lib/api';

type Failed = Extract<ApiResult<unknown>, { ok: false }>;

const TITLES: Record<Failed['failure'], string> = {
  invalid: 'This request is not valid',
  not_found: 'Not found',
  rate_limited: 'Too many requests',
  unauthorized: 'Not signed in',
  unavailable: 'The data could not be loaded',
};

export function FailureState({ result }: { result: Failed }) {
  return (
    <div role="alert" className="card space-y-1 p-6">
      <p className="font-semibold">{TITLES[result.failure]}</p>
      <p className="text-muted">{result.message}</p>
      {result.requestId !== null && (
        <p className="text-muted">
          Request ID: <code>{result.requestId}</code>
        </p>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card space-y-1 p-10 text-center">
      <p className="font-semibold">{title}</p>
      <p className="text-muted">{children}</p>
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">{label}</span>
      <div className="h-9 w-56 animate-pulse rounded-md bg-hover motion-reduce:animate-none" />
      <div className="h-96 animate-pulse rounded-lg bg-hover motion-reduce:animate-none" />
    </div>
  );
}
