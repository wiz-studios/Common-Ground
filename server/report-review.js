import { reportLifetime } from './retention.js';

export async function recentReports(db, now = Date.now()) {
  const { results } = await db.prepare(
    'SELECT room,reason,ts FROM reports WHERE ts>=? ORDER BY ts DESC,room DESC LIMIT 100',
  ).bind(now - reportLifetime).all();
  return results;
}
