'use client';

interface Props {
  error: { digest?: string };
  reset: () => void;
}

/** For unexpected errors only. Pages show expected API failures themselves. */
export default function ErrorPage({ error, reset }: Props) {
  return (
    <div role="alert" className="card space-y-3 p-6">
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="text-muted">
        This page could not be shown.
        {error.digest !== undefined &&
          ` The server logged the cause with the code ${error.digest}.`}
      </p>
      <button type="button" className="button" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
