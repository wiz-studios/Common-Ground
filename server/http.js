import { timingSafeEqual } from 'node:crypto';
import { chat } from './chat.js';
import { retentionStatements } from './retention.js';

import { json } from './response.js';

const actions = new Set(['join', 'state', 'send', 'leave', 'report', 'retention']);

export function createHandler(getDatabase, getCronSecret = () => undefined, getCountry = () => null) {
  return async function handle(request) {
    const url = new URL(request.url);
    // Accept the public path and the destination used by Vercel rewrites.
    const action = url.pathname === '/api/chat'
      ? url.searchParams.get('action')
      : /^\/api\/([^/]+)\/?$/.exec(url.pathname)?.[1];

    if (!actions.has(action)) return json({ error: 'Not found.' }, 404);
    const method = action === 'retention' ? 'GET' : 'POST';
    if (request.method !== method) {
      return json({ error: 'Method not allowed.' }, 405, { allow: method });
    }

    try {
      if (action === 'retention') {
        const secret = getCronSecret();
        const actual = Buffer.from(request.headers.get('authorization') ?? '');
        const expected = Buffer.from(`Bearer ${secret ?? ''}`);
        if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
          return json({ error: 'Unauthorized.' }, 401);
        }
        const db = getDatabase();
        await db.batch(retentionStatements(db, Date.now()));
        return json({ ok: true });
      }
      return await chat(request, getDatabase, action, url.origin, getCountry);
    } catch {
      // Request bodies, tokens, connection URLs and SDK errors stay out of logs.
      console.error('Common Ground request failed', action);
      return json({ error: 'Live chat is temporarily unavailable.' }, 503);
    }
  };
}
