import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startLocal} from './local.mjs';

async function choose(page, label) {
  await page.locator('label.topic').filter({hasText: label}).click();
  await page.locator('#adult').check();
  await page.getByRole('button', {name: 'Find a match', exact: true}).click();
}
const heading = (page, name) => page.getByRole('heading', {name, exact: true}).waitFor();
const row = (page, text) => page.locator('#log .bubble').filter({hasText: text});
const receipt = (page, text, label) => row(page, text).getByText(label, {exact: true}).waitFor();
const currentRoom = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('common-ground.session')).room);
async function send(page, text) {
  await page.getByRole('textbox', {name: 'Your message'}).fill(text);
  await page.getByRole('button', {name: 'Send', exact: true}).click();
}
async function nextState(page) {
  const response = await page.waitForResponse(r => r.url().endsWith('/api/state') && r.ok());
  return response.json();
}

test('phone browsers wait, match, exchange receipts, recover, leave, and report in an isolated room', {timeout: 120_000}, async t => {
  const browser = await chromium.launch({channel: process.env.CG_BROWSER_CHANNEL || undefined});
  t.after(() => browser.close());
  const server = await startLocal(0, {getCountry: request => request.headers.get('x-test-country')});
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port;
  const pages = await Promise.all([[390,844], [375,812], [360,800]].map(async ([width, height]) => {
    const context = await browser.newContext({viewport: {width, height}, isMobile: true, hasTouch: true});
    const page = await context.newPage();
    page.setDefaultTimeout(14_000);
    return page;
  }));
  const [a, b, c] = pages;
  const errors = [];
  const joinRequests = new Map();
  for (const page of pages) {
    joinRequests.set(page, 0);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', r => {
      if (r.url().endsWith('/api/join')) joinRequests.set(page, joinRequests.get(page) + 1);
    });
    await page.goto(url);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.locator('.topic-copy strong').allTextContents(), ['Just Chatting', 'Music', 'Football']);
  }
  assert.equal((await a.locator('footer').innerText()).trim(), 'Adults only (18+)\nHow it works');
  const help = a.getByRole('button', {name: 'How it works', exact: true});
  await help.click();
  await a.getByRole('dialog', {name: 'How it works'}).waitFor();
  await a.keyboard.press('Escape');
  assert.equal(await help.evaluate(button => document.activeElement === button), true);
  await a.getByRole('button', {name: 'Find a match'}).click();
  assert.equal(await a.locator('#adult').evaluate(el => el.validity.valueMissing), true);
  assert.equal(joinRequests.get(a), 0);
  await a.route('**/api/join', route => route.fulfill({status: 502, contentType: 'text/plain', body: 'Bad gateway'}));
  await choose(a, 'Music');
  await a.getByText('Chat is temporarily unavailable. Try again.', {exact: true}).waitFor();
  await a.unroute('**/api/join');
  await choose(a, 'Music');
  await choose(b, 'Football');
  for (const page of [a, b]) assert.equal((await nextState(page)).state, 'waiting');
  await b.getByRole('button', {name: 'Cancel search'}).click();
  await b.locator('#lobby').waitFor();
  assert.equal((await nextState(a)).state, 'waiting');
  t.diagnostic('Different topics waited; cancellation returned to the picker.');
  assert.equal(await a.locator('#peerFlag').isVisible(), false);
  await b.context().setExtraHTTPHeaders({'x-test-country': 'KE'});
  await b.getByRole('checkbox', {name: 'Share my country flag'}).check();
  await choose(b, 'Music');
  for (const page of [a, b]) await heading(page, 'You’re matched');
  const room = await currentRoom(a);
  assert.ok(room);
  assert.equal(await currentRoom(b), room);
  assert.equal(await a.locator('#tag').textContent(), 'Music');
  const flag = a.getByRole('img', {name: 'Your match’s country flag for Kenya'});
  await flag.waitFor();
  await a.waitForFunction(() => document.getElementById('peerFlag').naturalWidth > 0);
  assert.equal(await flag.getAttribute('src'), '/flags/ke.svg');
  assert.equal(await b.locator('#peerFlag').isVisible(), false);
  assert.equal(await b.locator('#shareCountry').isChecked(), false);
  await choose(c, 'Music');
  assert.equal((await nextState(c)).state, 'waiting');

  const joinsBeforeDrop = joinRequests.get(b);
  await b.context().setOffline(true);
  await heading(b, 'Reconnecting…');
  await a.getByRole('button', {name: 'Use prompt'}).click();
  assert.equal(await a.locator('#message').inputValue(), 'What’s a song you never skip?');
  assert.equal(await a.locator('#log .bubble').count(), 0);
  const first = 'What’s a song you never skip on the way home?';
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await a.route('**/api/send', async route => {
    held.resolve();
    await release.promise;
    await route.continue();
  }, {times: 1});
  try {
    await send(a, first);
    await held.promise;
    await receipt(a, first, 'Sending');
  } finally {
    release.resolve();
  }
  await receipt(a, first, 'Sent');
  await heading(a, 'Your match is reconnecting…');
  assert.equal(await row(a, first).getByText('Delivered', {exact: true}).count(), 0);
  await b.context().setOffline(false);
  await row(b, first).waitFor();
  await receipt(a, first, 'Delivered');
  assert.equal(await currentRoom(b), room);
  await b.reload();
  await heading(b, 'You’re matched');
  await row(b, first).waitFor();
  assert.equal(await currentRoom(b), room);
  assert.equal(joinRequests.get(b), joinsBeforeDrop);
  t.diagnostic('Edited icebreaker sent. An offline peer kept it at Sent, then acknowledged it in the same room. Refresh also resumed without joining.');

  const reply = 'That bass line <3';
  await send(b, reply);
  await row(a, reply).waitFor();
  await receipt(b, reply, 'Delivered');

  // Use only the third browser’s own key, even when it knows the real room ID.
  const access = await c.evaluate(async targetRoom => {
    const {token} = JSON.parse(sessionStorage.getItem('common-ground.session'));
    const call = async (action, fields) => {
      const r = await fetch('/api/' + action, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({token, room: targetRoom, ...fields})});
      return {status: r.status, body: await r.json()};
    };
    return {read: await call('state', {after: 0}), write: await call('send', {text: 'Outside the pair', nonce: crypto.randomUUID()})};
  }, room);
  assert.equal(access.read.status, 409);
  assert.equal(access.read.body.messages, undefined);
  assert.equal(access.write.status, 409);
  assert.equal(access.write.body.id, undefined);
  assert.equal((await nextState(c)).state, 'waiting');
  assert.equal(await row(a, 'Outside the pair').count(), 0);
  await c.getByRole('button', {name: 'Cancel search'}).click();
  await c.locator('#lobby').waitFor();
  t.diagnostic('The third session could neither read the conversation nor post into it.');

  // Lose the response after the real server commits. Pause the sender’s polls
  // so the UI can exercise Retry before a poll independently confirms the send.
  const retryText = 'I’m adding that to my playlist.';
  const attempts = [];
  a.on('request', request => {
    if (request.url().endsWith('/api/send') && request.postDataJSON().text === retryText) {
      attempts.push(request.postDataJSON().nonce);
    }
  });
  await a.route('**/api/state', route => route.abort('internetdisconnected'));
  await heading(a, 'Reconnecting…');
  const accepted = Promise.withResolvers();
  await a.route('**/api/send', async route => {
    const response = await route.fetch();
    accepted.resolve(response.status());
    await response.dispose();
    await route.abort('failed');
  }, {times: 1});
  await send(a, retryText);
  await receipt(a, retryText, 'Not sent');
  assert.equal(await accepted.promise, 200);
  await row(b, retryText).waitFor();
  await row(a, retryText).getByRole('button', {name: 'Retry'}).click();
  await receipt(a, retryText, 'Sent');
  await a.unroute('**/api/state');
  await receipt(a, retryText, 'Delivered');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(await row(a, retryText).count(), 1);
  assert.equal(await row(b, retryText).count(), 1);
  t.diagnostic('Retry after a lost response reused the nonce and left one message in each browser.');

  assert.equal(await flag.isVisible(), true);
  await a.getByRole('button', {name: 'Leave', exact: true}).click();
  assert.equal(await flag.isVisible(), false);
  for (const page of [a, b]) {
    await heading(page, 'Chat ended');
    assert.equal(await page.locator('#log .bubble').count(), 0);
    await page.getByRole('button', {name: 'Back to topics'}).click();
    await choose(page, 'Football');
  }
  for (const page of [a, b]) await heading(page, 'You’re matched');
  assert.notEqual(await currentRoom(a), room);
  await b.getByRole('button', {name: 'Report', exact: true}).click();
  const reason = b.getByLabel('Reason for reporting');
  const submit = b.getByRole('button', {name: 'Submit report & leave'});
  await submit.click();
  assert.equal(await reason.evaluate(select => select.validity.valueMissing), true);
  await reason.selectOption('underage');
  await submit.click();
  await b.getByText('Report recorded.', {exact: false}).waitFor();
  for (const page of [a, b]) {
    await heading(page, 'Chat ended');
    await page.getByRole('button', {name: 'Find another match'}).click();
  }
  for (const page of [a, b]) assert.equal((await nextState(page)).state, 'waiting');
  assert.deepEqual(errors, []);
  t.diagnostic('Leave ended both browsers. Reporting ended the next chat and kept the reported sessions apart.');
});
