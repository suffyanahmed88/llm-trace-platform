import type { Metadata } from 'next';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { reason } = await searchParams;
  return (
    <main className="mx-auto max-w-sm px-4 py-24">
      <div className="card space-y-6 p-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">LLM Trace Platform</h1>
          <p className="text-muted">Sign in with a project API key to see its traces.</p>
        </div>
        {reason === 'rejected' && (
          <p role="status" className="text-danger">
            You were signed out because the API no longer accepts your key.
          </p>
        )}
        <LoginForm />
      </div>
    </main>
  );
}
