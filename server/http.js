import { timingSafeEqual } from 'node:crypto';
import { chat } from './chat.js';
import { moderation } from './moderation.js';
import { onlineSQL } from './activity.js';
import { grace, retentionStatements } from './retention.js';

import { json } from './response.js';

const actions = new Set(['join', 'state', 'send', 'leave', 'report', 'block', 'safety', 'online', 'moderation', 'retention']);

export function createHandler(getDatabase, getCronSecret = () => undefined, getCountry = () => null, getModeratorSecret = () => undefined) {
  return async function handle(request) {
    const url = new URL(request.url);
    // Accept the public path and the destination used by Vercel rewrites.
    const action = url.pathname === '/api/chat'
      ? url.searchParams.get('action')
      : /^\/api\/([^/]+)\/?$/.exec(url.pathname)?.[1];

    if (!actions.has(action)) return json({ error: 'Not found.' }, 404);
    const method = action === 'moderation' ? 'GET, POST' : ['retention', 'online'].includes(action) ? 'GET' : 'POST';
    if (!method.split(', ').includes(request.method)) {
      return json({ error: 'Method not allowed.' }, 405, { allow: method });
    }

    try {
      if (action === 'online') {
        return json(await getDatabase().prepare(onlineSQL).bind(Date.now() - grace).first());
      }
      if (action === 'retention' || action === 'moderation') {
        const admin = action === 'moderation';
        const secret = admin ? getModeratorSecret() : getCronSecret();
        if (admin && (secret?.trim().length < 32 || secret === getCronSecret() ||
            (request.headers.has('origin') && request.headers.get('origin') !== url.origin))) {
          return json({error: 'Unauthorized.'}, 401);
        }
        const actual = Buffer.from(request.headers.get('authorization') ?? '');
        const expected = Buffer.from(`Bearer ${secret ?? ''}`);
        if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
          return json({ error: 'Unauthorized.' }, 401);
        }
        const db = getDatabase();
        if (admin) return await moderation(request, db);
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
