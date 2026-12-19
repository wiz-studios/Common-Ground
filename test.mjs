import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {setup} from './local.mjs';
import worker from './dist/server/index.js';

const url = 'https://example.test';
const token = () => randomBytes(32).toString('hex');
const hash = key => createHash('sha256').update(key).digest('hex');
function fixture() {
  const env = setup();
  async function req(action, key, fields = {}, origin = url) {
    const response = await worker.fetch(new Request(url + '/api/' + action, {
      method: 'POST', headers: {origin, 'content-type': 'application/json'},
      body: JSON.stringify({token: key, ...fields})
    }), env);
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
  return {env, req, join, state};
}

test('two people match, delivery is explicit, unrelated sessions stay isolated, and report closes the chat', async () => {
  const {env, req, join, state} = fixture();
  const [a, b, c] = [token(), token(), token()];
  assert.equal((await worker.fetch(new Request(url), env)).status, 200);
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
  assert.deepEqual(received.messages, [{id: sent, text: message.text, mine: false, nonce: null}]);
  assert.equal((await state(a, {room})).peerAck, 0);
  await state(b, {room, after: sent + 100});
  assert.equal((await state(a, {room})).peerAck, 0);
  await state(b, {room, after: sent});
  assert.equal((await state(a, {room})).peerAck, sent);
  assert.equal((await req('report', b, {room, reason: 'spam'}))[0], 200);
  assert.equal((await state(a, {room})).state, 'ended');
  assert.equal((await state(b, {room})).state, 'ended');
  assert.equal(env.db.prepare('SELECT count(*) AS n FROM messages').get().n, 0);
  assert.equal(env.db.prepare('SELECT reason FROM reports WHERE room=?').get(room).reason, 'spam');
  for (const key of [a, b]) await join(key);
  assert.equal((await state(a)).state, 'waiting');
});

test('normal leave ends both sides', async () => {
  const {req, join, state} = fixture();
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

test('the picker and join endpoint support the same three topics', async () => {
  const {env, req, join} = fixture();
  const html = await (await worker.fetch(new Request(url), env)).text();
  const choices = [...html.matchAll(/name="topic" value="([^"]+)" data-label="([^"]+)"/g)].map(m => m.slice(1));
  assert.deepEqual(choices, [['casual', 'Just Chatting'], ['music', 'Music'], ['football', 'Football']]);
  for (const [value] of choices) await join(token(), value);
  for (const topic of ['sports', 'deep', 'tech', '', 'other']) {
    assert.equal((await req('join', token(), {topic, adult: true}))[0], 400);
  }
});

test('cancel removes a waiter, including when a match was assigned just before cancellation', async () => {
  const {req, join, state} = fixture();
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

test('a brief disconnect preserves the room and unacknowledged text, then expiry ends both sides', async () => {
  const {env, req, join, state} = fixture();
  const a = token(), b = token();
  await join(a, 'football');
  await join(b, 'football');
  const {room} = await state(a);
  const agePeer = ms => env.db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(Date.now()-ms, hash(b));
  agePeer(12_000);
  assert.equal((await state(a, {room})).reconnecting, true);
  const sent = (await req('send', a, {room, text: 'Still here', nonce: randomUUID()}))[1].id;
  assert.equal((await state(a, {room})).peerAck, 0);
  const back = await state(b, {room, after: 0});
  assert.equal(back.room, room);
  assert.equal(back.messages[0].id, sent);
  await state(b, {room, after: sent});
  assert.equal((await state(a, {room})).peerAck, sent);
  agePeer(46_000);
  assert.equal((await state(a, {room})).state, 'ended');
  assert.equal((await state(b, {room})).state, 'ended');
  assert.equal(env.db.prepare('SELECT count(*) AS n FROM messages').get().n, 0);
});

test('simultaneous polls pair exactly two of three people and repeated joins keep the same room', async () => {
  const {join, state} = fixture();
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

test('join-time cleanup preserves retry keys in active chats and expires abandoned data', async () => {
  const {env, req, join, state} = fixture();
  const a = token(), b = token();
  await join(a);
  await join(b);
  const {room} = await state(a);
  const message = {room, text: 'Keep only one copy', nonce: randomUUID()};
  const sent = (await req('send', a, message))[1].id;
  const old = Date.now() - 3_700_000;
  env.db.prepare('UPDATE messages SET ts=?').run(old);
  await join(token(), 'football');
  assert.equal((await req('send', a, message))[1].id, sent);
  assert.equal((await state(b, {room})).messages.length, 1);
  env.db.prepare('UPDATE sessions SET seen=? WHERE room=?').run(old, room);
  env.db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(hash(a), hash(b), randomUUID(), 'other', Date.now()-31*86400000);
  await join(token(), 'casual');
  for (const table of ['messages', 'reports']) assert.equal(env.db.prepare('SELECT count(*) AS n FROM '+table).get().n, 0);
  assert.equal(env.db.prepare('SELECT count(*) AS n FROM sessions WHERE room=?').get(room).n, 0);
});
