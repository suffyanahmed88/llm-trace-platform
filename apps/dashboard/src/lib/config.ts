export interface DashboardConfig {
  apiUrl: string;
  sessionSecret: string;
}

/** Reads the server-side settings. Messages name the variable and never contain its value. */
export function loadConfig(env: Record<string, string | undefined>): DashboardConfig {
  const apiUrl = env.API_URL ?? 'http://localhost:4100';
  if (!URL.canParse(apiUrl) || !/^https?:$/.test(new URL(apiUrl).protocol)) {
    throw new Error('API_URL must be an http or https URL');
  }
  const sessionSecret = env.SESSION_SECRET ?? '';
  if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must have at least 32 characters; see .env.example');
  }
  return { apiUrl: apiUrl.replace(/\/$/, ''), sessionSecret };
}
