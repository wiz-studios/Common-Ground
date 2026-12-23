export const grace = 45_000;

const hour = 3_600_000;
export const reportLifetime = 30 * 24 * hour;

export function retentionStatements(db, now) {
  const expired = now - hour;
  return [
    db.prepare(`DELETE FROM messages WHERE ts<? AND NOT EXISTS(
      SELECT 1 FROM sessions WHERE sessions.room=messages.room AND ended=0 AND seen>?
    )`).bind(expired, now - grace),
    db.prepare('DELETE FROM sessions WHERE seen<?').bind(expired),
    db.prepare('DELETE FROM reports WHERE ts<?').bind(now - reportLifetime),
  ];
}
