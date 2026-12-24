export const grace = 45_000;

const hour = 3_600_000;
export const reportLifetime = 30 * 24 * hour;

export function retentionStatements(db, now) {
  const expired = now - hour;
  return [
    // An abandoned room ends when its first participant's grace period runs out.
    db.prepare(`UPDATE chat_metrics SET finished=MAX(started,
      (SELECT MIN(seen) FROM sessions WHERE room=chat_metrics.room)+?)
      WHERE finished IS NULL AND EXISTS (
        SELECT 1 FROM sessions WHERE room=chat_metrics.room AND seen<=?
      )`).bind(grace, now - grace),
    db.prepare('DELETE FROM chat_metrics WHERE started<? AND finished IS NOT NULL').bind(now - reportLifetime),
    db.prepare('DELETE FROM blocks WHERE ts<?').bind(now - reportLifetime),
    db.prepare('DELETE FROM activity WHERE ts<=?').bind(now - 60_000),
    db.prepare(`DELETE FROM messages WHERE ts<? AND NOT EXISTS(
      SELECT 1 FROM sessions WHERE sessions.room=messages.room AND ended=0 AND seen>?
    )`).bind(expired, now - grace),
    db.prepare('DELETE FROM sessions WHERE seen<?').bind(expired),
    db.prepare('DELETE FROM reports WHERE ts<?').bind(now - reportLifetime),
    db.prepare('DELETE FROM safety_notes WHERE ts<?').bind(now - reportLifetime),
  ];
}
