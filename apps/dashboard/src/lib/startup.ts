import { loadConfig } from './config';

/** Next.js logs an error thrown at startup but keeps running, so this stops the process itself. */
export function requireValidConfig(): void {
  try {
    loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
