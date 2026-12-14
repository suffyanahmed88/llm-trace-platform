import { join } from 'node:path';
import { type NextConfig } from 'next';

const config: NextConfig = {
  // The Docker image runs a self-contained server; "npm start" uses the normal one.
  ...(process.env.BUILD_STANDALONE === '1' && { output: 'standalone' }),
  outputFileTracingRoot: join(import.meta.dirname, '../..'),
  poweredByHeader: false,
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'x-content-type-options', value: 'nosniff' },
          { key: 'referrer-policy', value: 'same-origin' },
          { key: 'x-frame-options', value: 'DENY' },
          { key: 'permissions-policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'strict-transport-security', value: 'max-age=31536000' },
        ],
      },
    ]),
};

export default config;
