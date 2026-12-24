import { createHmac, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { json } from './response.js';

// Vercel overwrites this header at ingress. Never accept a client-supplied IP
// outside that runtime. The key changes every minute, even on the same network.
export function networkKey(request, now, env = process.env) {
  if (env.VERCEL !== '1' || !env.ABUSE_SECRET || env.ABUSE_SECRET.length < 32) return null;
  const address = request.headers.get('x-vercel-forwarded-for')?.trim();
  if (!address || !isIP(address)) return null;
  return createHmac('sha256', env.ABUSE_SECRET)
    .update(Math.floor(now / 60000) + ':' + address).digest('hex');
}

export async function limitNetwork(db, action, actor, now) {
  if (!actor) return true;
  const kind = 'network-' + action;
  const limit = action === 'join' ? 40 : 6;
  const result = await db.prepare(`INSERT INTO activity(actor,kind,ts) SELECT ?,?,?
    WHERE (SELECT COUNT(*) FROM activity WHERE actor=? AND kind=? AND ts>?)<?`)
    .bind(actor, kind, now, actor, kind, now - 60000, limit).run();
  return result.meta.changes === 1;
}

export async function safetyNote(db, query, {browser, body, now}) {
  // Never attach a room, chat transcript, country, or browser ID to the note.
  const [, counter, inserted] = await db.batch([
    query("DELETE FROM activity WHERE ts<=?", now - 60000),
    query(`INSERT INTO activity(actor,kind,ts) SELECT ?,'note',?
      WHERE NOT EXISTS (SELECT 1 FROM activity WHERE actor=? AND kind='note' AND ts>?)`,
    browser, now, browser, now - 60000),
    query('INSERT INTO safety_notes(id,note,ts) SELECT ?,?,? WHERE changes()=1',
      randomUUID(), body.note.trim(), now),
  ]);
  if (!counter.meta.changes || !inserted.meta.changes) return json({error: 'Please wait a minute before sending another note.'}, 429);
  return json({ok: true});
}
