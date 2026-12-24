import { grace, reportLifetime } from './retention.js';
import { json, limitedBody } from './response.js';
import { onlineSQL } from './activity.js';

const week = 7 * 24 * 3_600_000;
const pageSize = 50;

export async function moderation(request, db) {
  const now = Date.now();
  if (request.method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return json({error: 'Expected JSON.'}, 415);
    }
    let body;
    try { body = await limitedBody(request); } catch { return json({error: 'Invalid request.'}, 400); }
    if (typeof body?.room !== 'string' || typeof body.reviewed !== 'boolean') {
      return json({error: 'Choose a report and a review status.'}, 400);
    }
    const sql = body.kind === 'note'
      ? 'UPDATE safety_notes SET reviewed_at=? WHERE id=? AND ts>=?'
      : 'UPDATE reports SET reviewed_at=? WHERE room=? AND ts>=?';
    const update = await db.prepare(sql)
      .bind(body.reviewed ? now : null, body.room, now - reportLifetime).run();
    return update.meta.changes ? json({ok: true}) : json({error: 'Report unavailable.'}, 404);
  }

  const params = new URL(request.url).searchParams;
  const page = Number(params.get('page') ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return json({error: 'Invalid page.'}, 400);
  const reviewed = params.get('queue') === 'reviewed';
  const [active, stats, reports] = await Promise.all([
    db.prepare(onlineSQL).bind(now - grace).first(),
    db.prepare(`WITH chats AS (
        SELECT started,wait_ms,COALESCE(finished,
          (SELECT MIN(seen)+? FROM sessions WHERE room=chat_metrics.room GROUP BY room HAVING MIN(seen)<=?)
        ) AS ended FROM chat_metrics WHERE started>=?
      ) SELECT COUNT(*) AS matches,ROUND(AVG(wait_ms)/2) AS averageWaitMs,
      ROUND(AVG(MAX(0,ended-started))) AS averageDurationMs FROM chats`)
      .bind(grace, now - grace, now - week).first(),
    db.prepare(`SELECT * FROM (
        SELECT room,reason,ts,reviewed_at,NULL AS note FROM reports WHERE ts>=?
        UNION ALL
        SELECT id AS room,'note' AS reason,ts,reviewed_at,note FROM safety_notes WHERE ts>=?
      ) WHERE reviewed_at IS ${reviewed ? 'NOT NULL' : 'NULL'}
      ORDER BY (reason='underage') DESC, ts DESC, room DESC LIMIT ? OFFSET ?`)
      .bind(now - reportLifetime, now - reportLifetime, pageSize + 1, page * pageSize).all(),
  ]);
  return json({metrics: {...active, ...stats}, reports: reports.results.slice(0, pageSize).map(({note, ...row}) =>
    note === null ? row : {...row, note}),
    more: reports.results.length > pageSize});
}
