import type { ReactNode } from 'react';
import { signOut } from '@/app/login/actions';
import { NavLink } from '@/components/nav-link';
import { requireSession } from '@/lib/session';

export default async function MainLayout({ children }: { children: ReactNode }) {
  const { projectName } = await requireSession();
  return (
    <>
      <a
        href="#content"
        className="button sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold">LLM Trace Platform</span>
          <nav aria-label="Main" className="flex gap-1">
            <NavLink href="/traces">Traces</NavLink>
            <NavLink href="/metrics">Metrics</NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="max-w-48 truncate text-muted">
              <span className="sr-only">Project: </span>
              {projectName}
            </span>
            <form action={signOut}>
              <button type="submit" className="button">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main
        id="content"
        tabIndex={-1}
        className="mx-auto max-w-6xl space-y-6 px-4 py-6 outline-none"
      >
        {children}
      </main>
    </>
  );
}
