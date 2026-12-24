import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {setup, startLocal} from './local.mjs';
import { createHandler } from './server/http.js';
import { readFile, mkdtemp, writeFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { adaptDatabase, createTursoClient } from './server/turso.js';
import { migrate } from './server/migrate.js';
import { recentReports } from './server/report-review.js';

const url = 'https://example.test';
const token = () => randomBytes(32).toString('hex');
const hash = key => createHash('sha256').update(key).digest('hex');
function requests(handle) {
  async function req(action, key, fields = {}, origin = url, headers = {}) {
    const response = await handle(new Request(url + '/api/' + action, {
      method: 'POST', headers: {origin, 'content-type': 'application/json', ...headers},
      body: JSON.stringify({token: key, ...fields})
    }));
    return [response.status, await response.json()];
  }
  async function join(key, topic = 'music') {
    assert.equal((await req('join', key, {topic, adult: true}))[0], 200);
  }
  async function state(key, fields) {
    const [status, body] = await req('state', key, fields);
    assert.equal(status, 200);
    return body;
  }
  return {req, join, state};
}

async function fixture(t) {
  const env = await setup();
  t.after(env.close);
  return {env, ...requests(createHandler(() => env.db))};
}

test('two people match, delivery is explicit, unrelated sessions stay isolated, and report closes the chat', async t => {
  const {env, req, join, state} = await fixture(t);
  const [a, b, c] = [token(), token(), token()];
  assert.equal((await req('join', a, {topic: 'music'}))[0], 400);
  assert.equal((await req('join', a, {topic: 'music', adult: true}, 'https://unrelated.test'))[0], 403);
  await join(a);
  await join(c, 'football');
  assert.equal((await state(a)).state, 'waiting');
  await join(b);
  const match = await state(a);
  assert.equal(match.state, 'matched');
  const room = match.room;
  assert.equal((await state(b)).room, room);
  assert.equal((await state(c)).state, 'waiting');

  const message = {room, text: 'What song are you playing?', nonce: randomUUID()};
  const sent = (await req('send', a, message))[1].id;
  assert.ok(sent);
  assert.equal((await req('send', a, message))[1].id, sent);
  const [readStatus, foreignRead] = await req('state', c, {room, after: 0});
  assert.equal(readStatus, 409);
  assert.equal(foreignRead.messages, undefined);
  assert.equal((await req('send', c, {...message, nonce: randomUUID()}))[0], 409);
  assert.equal((await req('report', c, {room, reason: 'spam'}))[0], 409);
  assert.equal((await req('leave', c, {room}))[0], 409);

  const received = await state(b, {room, after: 0});
  assert.deepEqual(received.messages, [{id: sent, ts: received.messages[0].ts, text: message.text, mine: false, nonce: null}]);
  assert.equal((await state(a, {room})).peerAck, 0);
  await state(b, {room, after: sent + 100});
  assert.equal((await state(a, {room})).peerAck, 0);
  await state(b, {room, after: sent});
  assert.equal((await state(a, {room})).peerAck, sent);
  assert.equal((await req('report', b, {room, reason: ''}))[0], 400);
  const reportTime = Date.now();
  assert.equal((await req('report', b, {room, reason: 'underage'}))[0], 200);
  assert.equal((await state(a, {room})).state, 'ended');
  assert.equal((await state(b, {room})).state, 'ended');
  assert.equal(await env.db.prepare('SELECT count(*) AS n FROM messages').first('n'), 0);
  const reports = await recentReports(env.db);
  assert.equal(reports.length, 1);
  assert.ok(reports[0].ts >= reportTime);
  assert.deepEqual(reports[0], {room, reason: 'underage', ts: reports[0].ts});
  assert.deepEqual(await recentReports(env.db, reportTime + 31 * 86_400_000), []);
  for (const key of [a, b]) await join(key);
  assert.equal((await state(a)).state, 'waiting');
});

test('available country flags are shown by default only to the match', async t => {
  const {env: {db}} = await fixture(t);
  let lookups = 0;
  const {req, state} = requests(createHandler(() => db, undefined, request => {
    lookups++;
    return request.headers.get('x-vercel-ip-country');
  }));
  const [a, b, c, d] = Array.from({length: 4}, token);
  const join = (key, topic, fields, country) => req('join', key, {topic, adult: true, ...fields}, url, {
    'x-vercel-ip-country': country, 'x-vercel-ip-city': 'ignored',
  });

  assert.equal((await join(a, 'music', {country: 'US'}, 'ke'))[0], 200);
  assert.deepEqual(await state(a), {state: 'waiting', topic: 'music', online: 1, suggestion: null});
  assert.equal((await join(b, 'music', {}, 'UG'))[0], 200);
  const match = await state(a);
  assert.equal(match.state, 'matched');
  assert.equal(match.peerCountry, 'UG');
  assert.equal((await state(b, {room: match.room})).peerCountry, 'KE');

  assert.equal((await join(c, 'casual', {shareCountry: false, country: 'US'}, 'US'))[0], 200);
  const [status, foreign] = await req('state', c, {room: match.room});
  assert.equal(status, 409);
  assert.equal(foreign.peerCountry, undefined);
  assert.equal(lookups, 2);
  assert.equal((await join(d, 'casual', {}, 'XX'))[0], 200);
  const other = await state(c);
  assert.equal(other.state, 'matched');
  assert.equal(other.peerCountry, null);
  assert.equal((await state(d, {room: other.room})).peerCountry, null);

  assert.equal((await req('leave', a, {room: match.room}))[0], 200);
  assert.deepEqual(await state(b, {room: match.room}), {state: 'ended'});
  assert.equal(await db.prepare('SELECT count(*) AS n FROM sessions WHERE country IS NOT NULL').first('n'), 0);
});

test('normal leave ends both sides', async t => {
  const {req, join, state} = await fixture(t);
  const a = token(), b = token();
  await join(a, 'casual');
  await join(b, 'casual');
  const {room} = await state(a);
  assert.ok(room);
  assert.equal((await req('leave', a, {room}))[0], 200);
  assert.equal((await state(a, {room})).state, 'ended');
  assert.equal((await state(b, {room})).state, 'ended');
  assert.equal((await req('send', b, {room, text: 'Late', nonce: randomUUID()}))[0], 409);
});

test('the picker and join endpoint support the same three topics', async t => {
  const {req, join} = await fixture(t);
  const html = await readFile(new URL('./dist/index.html', import.meta.url), 'utf8');
  const choices = [...html.matchAll(/name="topic" value="([^"]+)" data-label="([^"]+)"/g)].map(m => m.slice(1));
  assert.deepEqual(choices, [['casual', 'Just Chatting'], ['music', 'Music'], ['football', 'Football']]);
  for (const [value] of choices) await join(token(), value);
  for (const topic of ['sports', 'deep', 'tech', '', 'other']) {
    assert.equal((await req('join', token(), {topic, adult: true}))[0], 400);
  }
});

test('cancel removes a waiter, including when a match was assigned just before cancellation', async t => {
  const {req, join, state} = await fixture(t);
  const a = token(), b = token();
  await join(a);
  assert.equal((await state(a)).state, 'waiting');
  await req('leave', a, {room: null});
  await join(b);
  assert.equal((await state(b)).state, 'waiting');
  await join(a);
  const {room} = await state(b);
  assert.ok(room);
  await req('leave', a, {room: null});
  assert.equal((await state(b, {room})).state, 'ended');
});

test('a brief disconnect preserves the room and unacknowledged text, then expiry ends both sides', async t => {
  const {env, req, join, state} = await fixture(t);
  const a = token(), b = token();
  await join(a, 'football');
  await join(b, 'football');
  const {room} = await state(a);
  const agePeer = ms => env.db.prepare('UPDATE sessions SET seen=? WHERE id=?').bind(Date.now() - ms, hash(b)).run();
  await agePeer(12_000);
  assert.equal((await state(a, {room})).reconnecting, true);
  const sent = (await req('send', a, {room, text: 'Still here', nonce: randomUUID()}))[1].id;
  assert.equal((await state(a, {room})).peerAck, 0);
  const back = await state(b, {room, after: 0});
  assert.equal(back.room, room);
  assert.equal(back.messages[0].id, sent);
  await state(b, {room, after: sent});
  assert.equal((await state(a, {room})).peerAck, sent);
  await agePeer(46_000);
  assert.equal((await state(a, {room})).state, 'ended');
  assert.equal((await state(b, {room})).state, 'ended');
  assert.equal(await env.db.prepare('SELECT count(*) AS n FROM messages').first('n'), 0);
});

test('simultaneous polls pair exactly two of three people and repeated joins keep the same room', async t => {
  const {join, state} = await fixture(t);
  const keys = [token(), token(), token()];
  await Promise.all(keys.map(key => join(key)));
  const snapshots = await Promise.all(keys.map(key => state(key)));
  const matched = snapshots.filter(s => s.state === 'matched');
  assert.equal(matched.length, 2);
  assert.equal(matched[0].room, matched[1].room);
  assert.equal(snapshots.filter(s => s.state === 'waiting').length, 1);
  const participant = keys[snapshots.findIndex(s => s.state === 'matched')];
  await join(participant);
  assert.equal((await state(participant)).room, matched[0].room);
});

test('join-time cleanup preserves retry keys in active chats and expires abandoned data', async t => {
  const {env, req, join, state} = await fixture(t);
  const a = token(), b = token();
  await join(a);
  await join(b);
  const {room} = await state(a);
  const message = {room, text: 'Keep only one copy', nonce: randomUUID()};
  const sent = (await req('send', a, message))[1].id;
  const old = Date.now() - 3_700_000;
  await env.db.prepare('UPDATE messages SET ts=?').bind(old).run();
  await join(token(), 'football');
  assert.equal((await req('send', a, message))[1].id, sent);
  assert.equal((await state(b, {room})).messages.length, 1);
  await env.db.prepare('UPDATE sessions SET seen=? WHERE room=?').bind(old, room).run();
  await env.db.prepare('INSERT INTO reports(reporter,peer,room,reason,ts) VALUES(?,?,?,?,?)').bind(hash(a), hash(b), randomUUID(), 'other', Date.now() - 31 * 86_400_000).run();
  await join(token(), 'casual');
  for (const table of ['messages', 'reports']) assert.equal(await env.db.prepare('SELECT count(*) AS n FROM ' + table).first('n'), 0);
  assert.equal(await env.db.prepare('SELECT count(*) AS n FROM sessions WHERE room=?').bind(room).first('n'), 0);
});


test('the Turso adapter binds parameters and rolls back a failed batch', async t => {
  const {env: {db}} = await fixture(t);
  const insert = db.prepare('INSERT INTO reports(reporter,peer,room,reason,ts) VALUES (?, ?, ?, ?, ?)');
  const data = [hash(token()), hash(token()), randomUUID(), 'spam', Date.now()];
  const statement = insert.bind(...data);
  await assert.rejects(db.batch([statement, insert.bind(...data)]));
  const select = db.prepare('SELECT reason FROM reports WHERE room=?').bind(data[2]);
  assert.equal(await select.first(), null);
  const result = await statement.run();
  assert.equal(result.success, true);
  assert.equal(result.meta.changes, 1);
  assert.deepEqual(await select.first(), {reason: 'spam'});
  assert.equal(await select.first('reason'), 'spam');
  assert.deepEqual((await select.all()).results, [{reason: 'spam'}]);
  assert.deepEqual(await db.batch([]), []);
  const other = await fixture(t);
  await assert.rejects(other.env.db.batch([statement]), /from this database/);
});

test('the schema migration is all-or-nothing and verifies its recorded checksum', async t => {
  const client = createClient({url: 'file::memory:'});
  t.after(() => client.close());
  const directory = await mkdtemp(pathJoin(tmpdir(), 'common-ground-migration-'));
  const broken = pathJoin(directory, 'initial.sql');
  t.after(async () => {
    await rm(broken, {force: true});
    await rmdir(directory);
  });
  await writeFile(broken, 'CREATE TABLE transient (id TEXT);\n--> statement-breakpoint\nINVALID SQL;');
  await assert.rejects(migrate(client, pathToFileURL(broken)));
  assert.equal((await client.execute("SELECT name FROM sqlite_schema WHERE type='table'")).rows.length, 0);
  assert.equal(await migrate(client), true);
  assert.equal(await migrate(client), false);
  await assert.rejects(migrate(client, pathToFileURL(broken)), /checksum/);

  const preexisting = createClient({url: 'file::memory:'});
  t.after(() => preexisting.close());
  await preexisting.execute('CREATE TABLE sessions (id TEXT)');
  await preexisting.execute("INSERT INTO sessions VALUES ('existing')");
  await assert.rejects(migrate(preexisting));
  assert.equal((await preexisting.execute('SELECT id FROM sessions')).rows[0].id, 'existing');
  assert.equal((await preexisting.execute("SELECT name FROM sqlite_schema WHERE name='schema_migrations'")).rows.length, 0);
});

test('the country migration preserves sessions and the checksum from the first release', async t => {
  const client = createClient({url: 'file::memory:'});
  t.after(() => client.close());
  const schema = (await readFile(new URL('./drizzle/0000_initial.sql', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  await client.executeMultiple(schema);
  await client.execute('CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, digest TEXT NOT NULL)');
  const digest = createHash('sha256').update(schema).digest('hex');
  await client.execute({
    sql: 'INSERT INTO schema_migrations VALUES (?,?)',
    args: ['0000_initial', digest],
  });
  await client.execute("INSERT INTO sessions(id,topic,seen,queued) VALUES ('existing','music',1,1)");
  assert.equal(await migrate(client), true);
  assert.equal(await migrate(client), false);
  const db = adaptDatabase(client);
  assert.deepEqual(await db.prepare('SELECT id,topic,country FROM sessions').first(), {
    id: 'existing', topic: 'music', country: null,
  });
  assert.equal(await db.prepare("SELECT digest FROM schema_migrations WHERE id='0000_initial'").first('digest'), digest);
});

test('separate function instances share consistent matching, delivery and room closure', async t => {
  const clients = Array.from({length: 3}, () => createClient({url: 'file::memory:?cache=shared'}));
  t.after(() => {
    for (const client of clients) client.close();
  });
  await migrate(clients[0]);
  const databases = clients.map(adaptDatabase);
  const [a, b, c] = databases.map((db, index) => ({
    key: token(),
    ...requests(createHandler(() => db)),
    next: requests(createHandler(() => databases[(index + 1) % databases.length])),
  }));
  const people = [a, b, c];
  await Promise.all(people.map(person => person.join(person.key)));
  const states = await Promise.all(people.map(person => person.next.state(person.key)));
  const members = people.filter((_, index) => states[index].state === 'matched');
  assert.equal(members.length, 2);
  const [sender, receiver] = members;
  const room = states.find(result => result.state === 'matched').room;
  assert.equal(states.filter(result => result.room === room).length, 2);

  const payload = {room, text: 'One copy', nonce: randomUUID()};
  const deliveries = await Promise.all([sender.req('send', sender.key, payload), sender.next.req('send', sender.key, payload)]);
  assert.equal(deliveries[0][0], 200);
  assert.deepEqual(deliveries[0], deliveries[1]);

  const [closed, competingSend, competingJoin] = await Promise.all([
    receiver.req('report', receiver.key, {room, reason: 'other'}),
    sender.next.req('send', sender.key, {...payload, nonce: randomUUID()}),
    sender.req('join', sender.key, {topic: 'music', adult: true}),
  ]);
  assert.equal(closed[0], 200);
  assert.ok([200, 409].includes(competingSend[0]));
  assert.equal(competingJoin[0], 200);
  assert.equal((await receiver.state(receiver.key, {room})).state, 'ended');
  assert.equal(await databases[0].prepare('SELECT count(*) AS n FROM messages WHERE room=?').bind(room).first('n'), 0);
  assert.equal(await databases[0].prepare('SELECT count(*) AS n FROM reports WHERE room=?').bind(room).first('n'), 1);
});

test('concurrent sends enforce the sender limit and retain accepted retry keys', async t => {
  const {req, join, state} = await fixture(t);
  const a = token(), b = token();
  await join(a);
  await join(b);
  const {room} = await state(a);
  const messages = Array.from({length: 12}, (_, index) => ({room, text: 'test ' + index, nonce: randomUUID()}));
  const sent = await Promise.all(messages.map(message => req('send', a, message)));
  assert.equal(sent.filter(([status]) => status === 200).length, 8);
  assert.equal(sent.filter(([status]) => status === 429).length, 4);
  const accepted = sent.findIndex(([status]) => status === 200);
  assert.deepEqual(await req('send', a, messages[accepted]), sent[accepted]);
  assert.equal((await state(b, {room})).messages.length, 8);
});

test('scheduled retention requires its bearer secret and prunes eligible idle records', async t => {
  const {env: {db}} = await fixture(t);
  const room = randomUUID();
  const activeRoom = randomUUID();
  const [reporter, peer, active] = [token(), token(), token()].map(hash);
  const now = Date.now();
  const stale = now - 3_700_000;
  await db.batch([
    db.prepare('INSERT INTO sessions(id,topic,seen,queued,room,ended,ack) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(reporter, 'casual', stale, stale, room, 0, 0),
    db.prepare('INSERT INTO sessions(id,topic,seen,queued,room,ended,ack) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(active, 'casual', now, now, activeRoom, 0, 0),
    db.prepare('INSERT INTO messages(room,sender,nonce,message,ts) VALUES (?, ?, ?, ?, ?)').bind(room, reporter, randomUUID(), 'idle', stale),
    db.prepare('INSERT INTO messages(room,sender,nonce,message,ts) VALUES (?, ?, ?, ?, ?)').bind(activeRoom, active, randomUUID(), 'active', stale),
    db.prepare('INSERT INTO reports(reporter,peer,room,reason,ts) VALUES (?, ?, ?, ?, ?)').bind(reporter, peer, room, 'spam', now - 31 * 86_400_000),
    db.prepare('INSERT INTO reports(reporter,peer,room,reason,ts) VALUES (?, ?, ?, ?, ?)').bind(reporter, peer, activeRoom, 'spam', now),
  ]);
  const request = (headers, method = 'GET') => new Request(url + '/api/retention', {method, headers});
  let connections = 0;
  const getDatabase = () => { connections++; return db; };
  const secret = randomBytes(32).toString('hex');
  const handle = createHandler(getDatabase, () => secret);
  const auth = {authorization: 'Bearer ' + secret};
  assert.equal((await createHandler(getDatabase)(request(auth))).status, 401);
  assert.equal((await handle(request({}))).status, 401);
  assert.equal((await handle(request({authorization: 'Bearer ' + '0'.repeat(64)}))).status, 401);
  assert.equal((await handle(request(auth, 'POST'))).status, 405);
  assert.equal(connections, 0);
  assert.equal((await handle(request(auth))).status, 200);
  assert.equal(connections, 1);
  for (const table of ['sessions', 'messages', 'reports']) {
    assert.deepEqual((await db.prepare('SELECT room FROM ' + table).all()).results, [{room: activeRoom}]);
  }
});

test('the local static build and Vercel function routing preserve security headers', async t => {
  const server = await startLocal();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const [file, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css'], ['/phone-line.webp', 'image/webp'], ['/flags/ke.svg', 'image/svg+xml']]) {
    const res = await fetch(origin + file, {method: 'HEAD'});
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith(type));
    assert.ok(res.headers.get('content-security-policy').includes("default-src 'none'"));
  }
  for (const file of ['/server/chat.js', '/drizzle/0000_initial.sql', '/.env.local', '/flags/xx.svg']) {
    const res = await fetch(origin + file);
    assert.equal(res.status, 404);
    await res.text();
  }
  const {default: functionEntry} = await import('./api/chat.js');
  const action = url + '/api/chat?action=join';
  const get = await functionEntry.fetch(new Request(action));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal(get.headers.get('cache-control'), 'no-store');
  const rejected = await functionEntry.fetch(new Request(action, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({token: token(), overflow: 'x'.repeat(4096)}),
  }));
  assert.equal(rejected.status, 400);
  assert.equal((await functionEntry.fetch(new Request(url + '/api/chat?action=unknown'))).status, 404);
  for (const databaseUrl of ['http://localhost', 'file:chat.db', 'libsql://user:pass@example.test']) {
    assert.throws(() => createTursoClient({TURSO_DATABASE_URL: databaseUrl, TURSO_AUTH_TOKEN: 'fixture'}), /secure/);
  }
});

test('only eligible browsers contribute suggestions, switching topic is explicit, and blocks survive fresh tabs', async t => {
  const {env: {db}, req, state} = await fixture(t);
  const handle = createHandler(() => db);
  const online = async () => (await handle(new Request(url + '/api/online'))).json();
  const [x, y] = [token(), token()];
  const search = async (key, browser, topic) => {
    assert.equal((await req('join', key, {browser, topic, adult: true}))[0], 200);
  };
  const a = token(), b = token(), c = token();
  assert.deepEqual(await online(), {online: 0});
  await search(a, x, 'music');
  await search(c, x, 'music');
  assert.deepEqual(await state(a), {state: 'waiting', topic: 'music', online: 1, suggestion: null});
  await req('leave', c);
  await search(b, y, 'football');
  assert.deepEqual(await state(a), {state: 'waiting', topic: 'music', online: 2, suggestion: 'football'});
  await search(a, x, 'football');
  const {room} = await state(a);
  assert.ok(room);
  assert.equal((await req('join', b, {browser: y, topic: 'music', adult: true}))[0], 409);
  assert.equal((await state(b)).room, room);
  assert.equal((await req('block', c, {room}))[0], 409);
  assert.equal((await req('block', a))[0], 409);
  await req('send', a, {room, text: 'hello', nonce: randomUUID()});
  assert.equal((await req('block', b, {room}))[0], 200);
  assert.equal((await state(a, {room})).state, 'ended');
  for (const table of ['reports', 'messages']) {
    assert.equal(await db.prepare('SELECT count(*) AS n FROM ' + table).first('n'), 0);
  }
  assert.deepEqual(await online(), {online: 0});
  const d = token(), e = token();
  await search(d, x, 'music');
  await search(e, y, 'football');
  assert.equal((await state(d)).suggestion, null);
  await search(e, y, 'music');
  for (const id of [d, e]) assert.equal((await state(id)).state, 'waiting');
  await db.prepare('UPDATE sessions SET seen=?').bind(Date.now() - 46000).run();
  assert.deepEqual(await online(), {online: 0});
  await db.prepare('UPDATE blocks SET ts=0').run();
  await search(d, x, 'music');
  await search(e, y, 'music');
  assert.equal((await state(d)).state, 'matched');
  assert.equal(await db.prepare('SELECT count(*) AS n FROM blocks').first('n'), 0);
});

test('typing is scoped to the live room, expires, clears on send, and message timestamps survive retries', async t => {
  const {env: {db}, join, state, req} = await fixture(t);
  const a = token(), b = token(), outsider = token();
  await join(a);
  await join(b);
  const {room} = await state(b);
  await state(a, {room, typing: true});
  assert.equal((await state(b, {room})).typing, true);
  assert.equal((await state(outsider, {room})).typing, undefined);
  await db.prepare('UPDATE sessions SET typing_until=1').run();
  assert.equal((await state(b, {room})).typing, false);
  await state(a, {room, typing: true});
  const payload = {room, text: 'Good morning', nonce: randomUUID()};
  const start = Date.now();
  const [status, sent] = await req('send', a, payload);
  assert.equal(status, 200);
  assert.ok(sent.ts >= start && sent.ts <= Date.now());
  const seen = await state(b, {room});
  assert.equal(seen.typing, false);
  assert.equal(seen.messages[0].ts, sent.ts);
  assert.deepEqual((await req('send', a, payload))[1], sent);
});

test('duplicate, cross-room and search flood limits leave retries idempotent', async t => {
  const {req, join, state} = await fixture(t);
  const browser = token();
  const search = key => req('join', key, {topic: 'music', adult: true, browser});
  const a = token(), b = token();
  await search(a);
  await join(b);
  const {room} = await state(a);
  const repeated = {text: 'Same link', room, nonce: randomUUID()};
  for (let i = 0; i < 3; i++) {
    assert.equal((await req('send', a, i ? {...repeated, nonce: randomUUID()} : repeated))[0], 200);
  }
  assert.equal((await req('send', a, {...repeated, text: ' SAME LINK ', nonce: randomUUID()}))[0], 429);
  assert.equal((await req('send', a, repeated))[0], 200);
  for (let i = 0; i < 5; i++) {
    assert.equal((await req('send', a, {room, text: 'Another ' + i, nonce: randomUUID()}))[0], 200);
  }
  await req('leave', a, {room});
  const fresh = token();
  await search(fresh);
  await join(b);
  const second = await state(fresh);
  assert.equal((await req('send', fresh, {room: second.room, text: 'New tab', nonce: randomUUID()}))[0], 429);
  for (let i = 0; i < 10; i++) assert.equal((await search(token()))[0], 200);
  const rejected = token();
  assert.equal((await search(rejected))[0], 429);
  assert.equal((await state(rejected)).state, 'ended');
});

test('moderation requires a dedicated key, limits data, measures matches once, and supports review and reopening', async t => {
  const {env: {db}, req, join, state} = await fixture(t);
  const cron = token(), secret = token();
  let connections = 0;
  const handler = key => createHandler(() => { connections++; return db; }, () => cron, undefined, () => key);
  const call = (auth, payload, path = '/api/moderation', access = secret, origin = url) => handler(access)(new Request(url + path, {
    method: payload ? 'POST' : 'GET',
    headers: {authorization: 'Bearer ' + auth, origin, 'content-type': 'application/json'},
    body: payload ? JSON.stringify(payload) : undefined,
  }));
  for (const key of [cron, '', token()]) assert.equal((await call(key)).status, 401);
  for (const key of [null, cron, 'short']) assert.equal((await call(key, null, '/api/moderation', key)).status, 401);
  assert.equal((await call(secret, {}, '/api/moderation', secret, 'https://other.test')).status, 401);
  assert.equal(connections, 0);
  const a = token(), b = token();
  await join(a);
  await join(b);
  await db.prepare('UPDATE sessions SET queued=queued-2000').run();
  const {room} = await state(a);
  await state(a);
  await state(b);
  const live = await (await call(secret, null, '/api/chat?action=moderation')).json();
  assert.equal(live.metrics.online, 2);
  assert.equal(live.metrics.matches, 1);
  assert.ok(live.metrics.averageWaitMs >= 2000);
  assert.equal(live.metrics.averageDurationMs, null);
  await db.prepare('UPDATE chat_metrics SET started=started-6000').run();
  await req('send', a, {room, text: 'Private text', nonce: randomUUID()});
  await req('report', b, {room, reason: 'harassment'});
  const res = await call(secret);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const closed = await res.json();
  assert.equal(closed.metrics.online, 0);
  assert.ok(closed.metrics.averageDurationMs >= 6000);
  assert.equal(closed.reports.length, 1);
  assert.deepEqual(Object.keys(closed.reports[0]).sort(), ['reason', 'reviewed_at', 'room', 'ts']);
  assert.equal((await call(secret, {room, reviewed: 'false'})).status, 400);
  assert.equal((await call(secret, {room, reviewed: true})).status, 200);
  assert.equal((await (await call(secret)).json()).reports.length, 0);
  const reviewed = await (await call(secret, null, '/api/moderation?queue=reviewed')).json();
  assert.ok(reviewed.reports[0].reviewed_at);
  assert.equal((await call(secret, {room, reviewed: false})).status, 200);
  assert.equal((await (await call(secret)).json()).reports.length, 1);
  await db.prepare('UPDATE activity SET ts=0').run();
  await db.prepare('UPDATE chat_metrics SET started=0').run();
  await join(token());
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM activity WHERE ts=0').first('n'), 0);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM chat_metrics').first('n'), 0);
});

test('trusted network limits survive new browser keys, expire and never record the address', async t => {
  const {networkKey, limitNetwork} = await import('./server/safety.js');
  const {env: {db}} = await fixture(t);
  const now = 600_000;
  const config = {VERCEL: '1', ABUSE_SECRET: token()};
  const address = '198.51.100.5';
  const request = new Request(url, {headers: {'x-vercel-forwarded-for': address}});
  const actor = networkKey(request, now, config);
  assert.ok(actor && !actor.includes(address));
  assert.equal(networkKey(request, now, {...config, VERCEL: '0'}), null);
  assert.equal(networkKey(new Request(url, {headers: {'x-forwarded-for': address}}), now, config), null);
  assert.equal(networkKey(request, now + 1000, config), actor);
  assert.notEqual(networkKey(request, now + 60000, config), actor);
  for (let n = 0; n < 40; n++) assert.equal(await limitNetwork(db, 'join', actor, now), true);
  assert.equal(await limitNetwork(db, 'join', actor, now), false);
  for (let n = 0; n < 6; n++) assert.equal(await limitNetwork(db, 'safety', actor, now), true);
  assert.equal(await limitNetwork(db, 'safety', actor, now), false);
  assert.equal(await limitNetwork(db, 'join', actor, now + 60001), true);
  assert.equal(await db.prepare('SELECT count(*) n FROM activity WHERE actor=?').bind(address).first('n'), 0);
});

test('private safety notes require validation, stay out of chat, and expire from the reviewer queue', async t => {
  const {env: {db}, req, join, state} = await fixture(t);
  const key = token(), browser = token(), peer = token(), secret = token();
  const note = '<img src=x> The safety dialog has a problem';
  const handler = createHandler(() => db, undefined, undefined, () => secret);
  const admin = (payload, queue = 'open') => handler(new Request(url + '/api/moderation?queue=' + queue, {
    method: payload ? 'POST' : 'GET',
    headers: {'content-type': 'application/json', authorization: 'Bearer ' + secret},
    body: payload ? JSON.stringify(payload) : undefined,
  }));
  for (const invalid of ['', '   ', 123, 'x'.repeat(401), '\0']) {
    assert.equal((await req('safety', key, {note: invalid, browser}))[0], 400);
  }
  assert.equal((await req('safety', key, {note, browser}, 'https://other.test'))[0], 403);
  await join(key);
  await join(peer);
  const {room} = await state(key);
  const responses = await Promise.all([key, token()].map(k => req('safety', k, {browser, note})));
  assert.deepEqual(responses.map(([code]) => code).sort(), [200, 429]);
  const other = await state(peer, {room});
  assert.equal(other.state, 'matched');
  assert.equal(other.messages.length, 0);
  assert.equal(JSON.stringify(other).includes(note), false);
  assert.equal((await handler(new Request(url + '/api/moderation'))).status, 401);
  const [row] = (await (await admin()).json()).reports;
  assert.equal(row.reason, 'note');
  assert.equal(row.note, note);
  assert.notEqual(row.room, room);
  assert.equal((await admin({kind: 'note', room: row.room, reviewed: true})).status, 200);
  assert.equal((await (await admin()).json()).reports.length, 0);
  assert.equal((await (await admin(null, 'reviewed')).json()).reports.length, 1);
  await db.prepare('UPDATE safety_notes SET ts=0').run();
  assert.equal((await (await admin(null, 'reviewed')).json()).reports.length, 0);
  await join(token(), 'football');
  assert.equal(await db.prepare('SELECT COUNT(*) AS count FROM safety_notes').first('count'), 0);
});
