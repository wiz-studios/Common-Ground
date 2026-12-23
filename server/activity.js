import { grace, reportLifetime } from './retention.js';

// Search and chat count as online. Visiting the lobby alone creates no record.
export const onlineSQL = `SELECT COUNT(DISTINCT COALESCE(browser,id)) AS online
  FROM sessions WHERE ended=0 AND seen>?`;

// A recommendation must obey exactly the same exclusions as a match.
const me = 'COALESCE(me.browser,me.id)';
const them = 'COALESCE(p.browser,p.id)';
const eligible = `FROM sessions p JOIN sessions me ON me.id=?
  WHERE p.room IS NULL AND me.room IS NULL AND p.ended=0 AND me.ended=0
  AND p.seen>? AND me.seen>? AND ${me}<>${them}
  AND NOT EXISTS (SELECT 1 FROM blocks
    WHERE a=MIN(${me},${them}) AND b=MAX(${me},${them}) AND ts>=?)
  AND NOT EXISTS (SELECT 1 FROM reports r WHERE
    (r.reporter=me.id AND r.peer=p.id) OR (r.reporter=p.id AND r.peer=me.id))`;

export function pair(query, id, now, room) {
  const cutoff = now - grace;
  return [
    query(`WITH pick AS MATERIALIZED (SELECT p.id ${eligible}
      AND p.topic=me.topic ORDER BY p.queued,p.id LIMIT 1)
      UPDATE sessions SET room=?,ack=0,typing_until=0
      WHERE (id=? OR id IN (SELECT id FROM pick)) AND EXISTS (SELECT 1 FROM pick)`,
    id, cutoff, cutoff, now - reportLifetime, room, id),
    // Only the winning, newly allocated room can have two rows here.
    query(`INSERT INTO chat_metrics(room,started,wait_ms)
      SELECT ?,?,SUM(MAX(0,?-queued)) FROM sessions WHERE room=? GROUP BY room HAVING COUNT(*)=2`,
    room, now, now, room),
    query(onlineSQL, cutoff),
    query(`SELECT p.topic ${eligible} AND p.topic<>me.topic
      ORDER BY p.queued,p.id LIMIT 1`, id, cutoff, cutoff, now - reportLifetime),
  ];
}
