import { createHash, randomUUID } from 'node:crypto';
import { topicChoices } from '../worker/topics.js';
import { json, limitedBody } from './response.js';
import { countryCode } from './country.js';
import { limitNetwork, networkKey, safetyNote } from './safety.js';
import { pair } from './activity.js';
import { grace, retentionStatements } from './retention.js';

const topics = new Set(topicChoices.map(topic => topic.value));
const reasons = new Set(['harassment', 'sexual', 'spam', 'underage', 'other']);
const tokenPattern = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sessionQuery = 'SELECT * FROM sessions WHERE id=?';
const currentRoom = 'id=? AND room=? AND ended=0 AND seen>?';
const chatEnded = () => json({ error: 'That chat already ended.' }, 409);
const ended = () => json({ state: 'ended' });
const first = result => result.results[0];

// Resolve membership in the same write batch as deletion and closing. The
// materialized selection keeps membership stable while the rows are updated.
function closeRoom(query, now, condition, ...args) {
  return [
    query(`UPDATE chat_metrics SET finished=MAX(started,MIN(?,
      (SELECT MIN(seen) FROM sessions WHERE room=chat_metrics.room)+?))
      WHERE finished IS NULL AND room=(SELECT room FROM sessions WHERE ` + condition + ')',
    now, grace, ...args),
    query('DELETE FROM messages WHERE room=(SELECT room FROM sessions WHERE ' + condition + ')', ...args),
    query('WITH closing AS MATERIALIZED (SELECT id,room FROM sessions WHERE ' + condition +
      ') UPDATE sessions SET ended=1,country=NULL,typing_until=0 WHERE id IN (SELECT id FROM closing) OR room IN (SELECT room FROM closing)',
    ...args),
  ];
}

async function join(db, query, { id, browser, body, country, now, cutoff }) {
  // Count joins across tabs without storing network addresses. The activity
  // insert and queue update share the same transaction, including on retries.
  const results = await db.batch([
    ...closeRoom(query, now, 'id=? AND room IS NOT NULL AND ended=0 AND seen<=?', id, cutoff),
    ...retentionStatements(db, now),
    query(`INSERT INTO activity(actor,kind,ts) SELECT ?,'join',?
      WHERE (SELECT COUNT(*) FROM activity WHERE actor=? AND kind='join' AND ts>?)<12`,
    browser, now, browser, now - 60_000),
    query(`INSERT INTO sessions(id,topic,seen,queued,room,ended,ack,country,browser,typing_until)
      SELECT ?,?,?,?,NULL,0,0,?,?,0 WHERE changes()=1
      ON CONFLICT(id) DO UPDATE SET topic=excluded.topic,seen=MAX(sessions.seen,excluded.seen),
      queued=CASE WHEN sessions.ended=0 AND sessions.seen>? AND sessions.topic=excluded.topic
        THEN sessions.queued ELSE excluded.queued END,
      room=NULL,ended=0,ack=0,country=excluded.country,browser=excluded.browser,typing_until=0
      WHERE sessions.ended=1 OR sessions.room IS NULL OR sessions.seen<=?`,
    id, body.topic, now, now, country, browser, cutoff, cutoff),
    query(sessionQuery, id),
  ]);
  if (!results.at(-3).meta.changes) return json({error: 'Too many searches. Try again in a minute.'}, 429);
  if (first(results.at(-1))?.topic !== body.topic) {
    return json({ error: 'Leave the current chat before starting a new one.' }, 409);
  }
  return json({ ok: true });
}

async function state(db, query, { id, body, room, now, cutoff }) {
  const after = Number.isSafeInteger(body.after) && body.after >= 0 ? body.after : 0;
  const statements = [
    ...closeRoom(query, now, `id=? AND ended=0 AND room IS NOT NULL AND (? IS NULL OR room=?)
      AND (seen<=? OR NOT EXISTS (SELECT 1 FROM sessions peer WHERE peer.room=sessions.room
      AND peer.id<>sessions.id AND peer.ended=0 AND peer.seen>?))`, id, room, room, cutoff, cutoff),
    query(`UPDATE sessions SET seen=MAX(seen,?),
      typing_until=CASE WHEN ? IS NULL THEN typing_until ELSE ? END WHERE id=? AND ended=0 AND seen>?
      AND (? IS NULL OR room=?)`, now, room, body.typing === true ? now + 3500 : 0, id, cutoff, room, room),
  ];
  if (room === null) statements.push(...pair(query, id, now, randomUUID()));
  if (room !== null && after > 0) {
    statements.push(query(`UPDATE sessions SET ack=MAX(ack,?) WHERE id=? AND room=? AND ended=0
      AND seen>? AND EXISTS (SELECT 1 FROM messages WHERE id=? AND room=?)`,
    after, id, room, cutoff, after, room));
  }
  const results = await db.batch([
    ...statements,
    query(sessionQuery, id),
    query(`SELECT peer.seen,peer.ack,peer.country,peer.typing_until FROM sessions me JOIN sessions peer ON peer.room=me.room
      WHERE me.id=? AND peer.id<>me.id AND me.ended=0 AND peer.ended=0 AND peer.seen>?
      AND (? IS NULL OR me.room=?)`, id, cutoff, room, room),
    query(`SELECT m.id,m.sender,m.nonce,m.message,m.ts FROM messages m JOIN sessions me ON me.room=m.room
      WHERE me.id=? AND me.ended=0 AND me.seen>? AND (? IS NULL OR me.room=?) AND m.id>?
      ORDER BY m.id LIMIT 75`, id, cutoff, room, room, after),
  ]);
  const [sessionResult, peerResult, messageResult] = results.slice(-3);
  const session = first(sessionResult);
  if (!session) return ended();
  if (room !== null && room !== session.room) return json({ error: 'You are not in that chat.' }, 409);
  if (session.ended || session.seen <= cutoff || !topics.has(session.topic)) return ended();
  if (!session.room) return json({
    state: 'waiting', topic: session.topic, online: first(results.at(-5)).online,
    suggestion: first(results.at(-4))?.topic ?? null,
  });
  const peer = first(peerResult);
  if (!peer) return ended();
  return json({
    state: 'matched',
    room: session.room,
    topic: session.topic,
    peerAck: peer.ack,
    peerCountry: countryCode(peer.country),
    typing: peer.typing_until > now,
    reconnecting: peer.seen < now - 7000,
    messages: messageResult.results.map(({ id: messageId, sender, nonce, message, ts }) => ({
      id: messageId, ts, text: message, mine: sender === id, nonce: sender === id ? nonce : null,
    })),
  });
}

async function leave(db, query, { id, room, now }) {
  // A match may have been assigned while a waiting browser was cancelling.
  const condition = 'id=? AND (? IS NULL OR room=?)';
  const [member] = await db.batch([
    query('SELECT id FROM sessions WHERE ' + condition, id, room, room),
    ...closeRoom(query, now, condition, id, room, room),
  ]);
  return first(member) ? json({ ok: true }) : chatEnded();
}

async function endForSafety(db, query, { id, body, room, now, cutoff }, report) {
  const statements = [
    query('SELECT id FROM sessions WHERE ' + currentRoom, id, room, cutoff),
    query(`INSERT OR REPLACE INTO blocks(a,b,ts)
      SELECT MIN(COALESCE(me.browser,me.id),COALESCE(peer.browser,peer.id)),
             MAX(COALESCE(me.browser,me.id),COALESCE(peer.browser,peer.id)),?
      FROM sessions me JOIN sessions peer ON peer.room=me.room
      WHERE me.id=? AND me.room=? AND me.ended=0 AND me.seen>? AND peer.id<>me.id`,
    now, id, room, cutoff),
  ];
  if (report) {
    statements.push(query(`INSERT OR IGNORE INTO reports(reporter,peer,room,reason,ts)
      SELECT ?,id,room,?,? FROM sessions WHERE room=? AND id<>?
      AND EXISTS (SELECT 1 FROM sessions WHERE ` + currentRoom + ')',
    id, body.reason, now, room, id, id, room, cutoff));
  }
  const [member] = await db.batch([...statements, ...closeRoom(query, now, currentRoom, id, room, cutoff)]);
  return first(member) ? json({ ok: true }) : chatEnded();
}

async function send(db, query, { id, body, room, now, cutoff }) {
  const [member, , message] = await db.batch([
    query('SELECT id FROM sessions WHERE ' + currentRoom, id, room, cutoff),
    query(`INSERT OR IGNORE INTO messages(room,sender,nonce,message,ts)
      SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE ` + currentRoom + `)
      AND (SELECT COUNT(*) FROM sessions WHERE room=? AND ended=0 AND seen>?)=2
      AND (SELECT COUNT(*) FROM activity WHERE kind='send' AND actor=(
        SELECT COALESCE(browser,id) FROM sessions WHERE id=?) AND ts>?)<8
      AND (SELECT COUNT(*) FROM messages WHERE sender=? AND ts>? AND message=? COLLATE NOCASE)<3
      AND (SELECT COUNT(*) FROM messages WHERE room=?)<400`,
    room, id, body.nonce, body.text.trim(), now, id, room, cutoff, room, cutoff, id, now - 10_000,
    id, now - 30_000, body.text.trim(), room),
    query('SELECT id,ts FROM messages WHERE sender=? AND nonce=? AND room=?', id, body.nonce, room),
  ]);
  if (!first(member)) return chatEnded();
  if (first(message)) return json(first(message));
  return json({ error: 'Message limit reached. Avoid repeated messages and try again shortly.' }, 429);
}

const actions = {
  join, state, leave, send, safety: safetyNote,
  report: (db, query, context) => endForSafety(db, query, context, true),
  block: (db, query, context) => endForSafety(db, query, context, false),
};

export async function chat(request, getDatabase, action, origin, getCountry) {
  const requestOrigin = request.headers.get('origin');
  if (requestOrigin && requestOrigin !== origin) return json({ error: 'Invalid origin.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Expected JSON.' }, 415);
  }

  let body;
  try {
    body = await limitedBody(request);
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  if (typeof body?.token !== 'string' || !tokenPattern.test(body.token)) {
    return json({ error: 'Invalid session.' }, 400);
  }
  const room = body.room ?? null;
  if (action === 'join' && (!topics.has(body.topic) || body.adult !== true)) {
    return json({ error: 'Choose a topic and confirm you’re 18 or older.' }, 400);
  }
  if ((action === 'send' || action === 'report' || action === 'block' || (action !== 'join' && room !== null)) &&
      (typeof room !== 'string' || !uuid.test(room))) return chatEnded();
  if (action === 'report' && !reasons.has(body.reason)) return json({ error: 'Choose a reason.' }, 400);
  if (action === 'send') {
    if (typeof body.text !== 'string' || typeof body.nonce !== 'string' || !uuid.test(body.nonce)) {
      return json({ error: 'Invalid message.' }, 400);
    }
    if (!body.text.trim() || body.text.trim().length > 500) return json({ error: 'Use 1–500 characters.' }, 400);
  }

  if (action === 'safety' && (typeof body.note !== 'string' || !body.note.trim() ||
      body.note.trim().length > 400 || body.note.includes('\0'))) {
    return json({error: 'Write a note of 1–400 characters.'}, 400);
  }
  const db = getDatabase();
  const query = (sql, ...args) => db.prepare(sql).bind(...args);
  const now = Date.now();
  const id = createHash('sha256').update(body.token).digest('hex');
  if (action === 'join' || action === 'safety') {
    if (!await limitNetwork(db, action, networkKey(request, now), now)) {
      return json({error: 'Too many requests from this network. Try again in a minute.'}, 429, {'retry-after': '60'});
    }
  }
  const browser = (action === 'join' || action === 'safety') && typeof body.browser === 'string' && tokenPattern.test(body.browser)
    ? createHash('sha256').update('browser:' + body.browser).digest('hex') : id;
  // An older page can still have an explicit choice to withhold the flag.
  const showFlag = body.shareCountry === undefined || body.shareCountry === true;
  const country = action === 'join' && showFlag ? countryCode(getCountry(request)) : null;
  return actions[action](db, query, { id, browser, body, room, country, now, cutoff: now - grace });
}
