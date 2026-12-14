/** Runs once when the server starts. */
export async function register(): Promise<void> {
  // Written this way so that the bundler leaves the import out of its edge runtime build.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { requireValidConfig } = await import('./lib/startup');
    requireValidConfig();
  }
}
