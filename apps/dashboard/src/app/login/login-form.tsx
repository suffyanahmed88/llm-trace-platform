'use client';

import { useActionState } from 'react';
import { signIn } from './actions';

export function LoginForm() {
  const [state, action, isPending] = useActionState(signIn, { error: null });
  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1">
        <label htmlFor="apiKey" className="font-medium">
          Project API key
        </label>
        <input
          id="apiKey"
          name="apiKey"
          type="password"
          autoComplete="off"
          required
          className="field"
          aria-describedby="apiKey-help"
          aria-invalid={state.error !== null}
        />
        <p id="apiKey-help" className="text-muted">
          The dashboard server keeps the key encrypted in a cookie that scripts in your browser
          cannot read.
        </p>
      </div>
      <p role="alert" className="text-danger empty:hidden">
        {state.error}
      </p>
      <button type="submit" className="button w-full" disabled={isPending}>
        {isPending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
