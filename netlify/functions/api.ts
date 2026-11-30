import serverless from 'serverless-http';
import { app } from '../../server.ts';

const expressHandler = serverless(app);

/**
 * Netlify Functions entrypoint for all /api/* routes.
 * Normalizes both `/.netlify/functions/api/...` and `/api/...` paths so Express routes always match.
 */
export const handler = async (event: any, context: any) => {
  const normalizedEvent = { ...event };
  const rawPath = String(normalizedEvent.path || '');

  if (rawPath.startsWith('/.netlify/functions/api')) {
    const suffix = rawPath.slice('/.netlify/functions/api'.length);
    normalizedEvent.path = `/api${suffix.startsWith('/') ? suffix : suffix ? `/${suffix}` : ''}`;
  } else if (rawPath && !rawPath.startsWith('/api')) {
    normalizedEvent.path = `/api${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;
  }

  return expressHandler(normalizedEvent, context);
};
