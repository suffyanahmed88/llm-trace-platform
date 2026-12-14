import Link from 'next/link';
import { connection } from 'next/server';

export default async function NotFound() {
  // Rendered per request, because a prebuilt page could not carry the nonce of the script policy.
  await connection();
  return (
    <main className="mx-auto max-w-md space-y-4 px-4 py-24 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="text-muted">
        This page or trace does not exist in your project. A new trace can take a moment to appear.
      </p>
      <Link href="/traces" className="button">
        Back to traces
      </Link>
    </main>
  );
}
