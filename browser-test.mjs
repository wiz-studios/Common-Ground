import {test} from 'node:test';
import {randomBytes} from 'node:crypto';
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
    page.setDefaultNavigationTimeout(30_000);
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
    await page.goto(url, {waitUntil: 'domcontentloaded'});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.locator('.topic-copy strong').allTextContents(), ['Just Chatting', 'Music', 'Football']);
  }
  assert.match(await a.locator('footer').innerText(), /Adults only.*Share.*How it works/s);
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

  await choose(c, 'Music');
  assert.equal((await nextState(c)).state, 'waiting');

  const joinsBeforeDrop = joinRequests.get(b);
  // Simulate a suspended tab and restoration around a network change.
  await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true})));
  await b.context().setOffline(true);
  await heading(b, 'Reconnecting…');
  assert.equal(await a.getByText('Optional icebreaker', {exact: true}).count(), 0);
  assert.equal(await a.locator('#message').inputValue(), '');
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
  await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true})));
  await row(b, first).waitFor();
  await receipt(a, first, 'Delivered');
  assert.equal(await currentRoom(b), room);
  await b.reload();
  await heading(b, 'You’re matched');
  await row(b, first).waitFor();
  assert.equal(await currentRoom(b), room);
  assert.equal(joinRequests.get(b), joinsBeforeDrop);
  t.diagnostic('A sent message was acknowledged after reconnecting, and refresh resumed the same room.');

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


async function assertPhoneLayout(page, width, label) {
  // Resize and visualViewport events are dispatched on the next render frame.
  await page.waitForFunction(() => {
    const height = parseFloat(document.documentElement.style.getPropertyValue('--chat-height'));
    return Math.abs(height - window.visualViewport.height) < 1;
  }, null, {timeout: 2500});
  const layout = await page.evaluate(() => {
    const viewport = window.visualViewport;
    const top = viewport.offsetTop;
    const bottom = top + viewport.height;
    const contained = ['header', '.chathead', '#log', '#compose', 'footer'].every(selector => {
      const bounds = document.querySelector(selector).getBoundingClientRect();
      return bounds.top >= top - 1 && bounds.bottom <= bottom + 1
        && bounds.left >= -1 && bounds.right <= innerWidth + 1;
    });
    const targets = ['#safety', '#block', '#report', '#leave', '#message', '#send', '#help'].map(selector => {
      const {width, height} = document.querySelector(selector).getBoundingClientRect();
      return [width, height];
    });
    return {
      contained,
      bounds: ['header', '.chathead', '#log', '#compose', 'footer'].map(selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return [selector, rect.left, rect.top, rect.right, rect.bottom];
      }),
      targets,
      viewportWidth: innerWidth,
      verticalOverflow: document.scrollingElement.scrollHeight > innerHeight + 1 || scrollY !== 0,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      threadHeight: document.querySelector('#log').clientHeight,
    };
  });
  assert.equal(layout.viewportWidth, width, label);
  assert.equal(layout.contained, true, label + ' fits within the visible viewport ' + JSON.stringify(layout.bounds));
  assert.equal(layout.verticalOverflow, false, label + ' has no page scrolling');
  assert.equal(layout.horizontalOverflow, false, label + ' has no horizontal overflow');
  assert.ok(layout.threadHeight >= 40, label + ' keeps room for the conversation (' + layout.threadHeight + 'px)');
  for (const [targetWidth, height] of layout.targets) {
    assert.ok(targetWidth >= 44 && height >= 44, label + ' keeps controls tappable');
  }
}

// Chromium can shrink the layout viewport. Other mobile browsers can leave it
// intact while shrinking and offsetting only the visible viewport.
async function useVisualKeyboard(page, height) {
  await page.evaluate(height => {
    const viewport = window.visualViewport;
    if (height === null) {
      delete viewport.height;
      delete viewport.offsetTop;
    } else {
      Object.defineProperties(viewport, {
        height: {value: height, configurable: true},
        offsetTop: {value: 18, configurable: true},
      });
    }
    viewport.dispatchEvent(new Event('resize'));
  }, height);
}

test('320px and 390px chat layouts keep controls visible across keyboard resizing and long threads', {timeout: 120_000}, async t => {
  const browser = await chromium.launch({channel: process.env.CG_BROWSER_CHANNEL || undefined, ignoreDefaultArgs: ['--hide-scrollbars']});
  t.after(() => browser.close());
  const server = await startLocal(0, {getCountry: request => request.headers.get('x-test-country')});
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port;
  const phones = [{width: 320, height: 690, keyboard: 300}, {width: 390, height: 844, keyboard: 390}];
  for (const phone of phones) {
    phone.page = await browser.newPage({
      viewport: {width: phone.width, height: phone.height},
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: phone.width === 390 ? {'x-test-country': 'KE'} : {},
    });
    phone.page.setDefaultTimeout(14_000);
    phone.page.setDefaultNavigationTimeout(30_000);
    await phone.page.goto(url, {waitUntil: 'domcontentloaded'});
    await choose(phone.page, 'Just Chatting');
  }
  const [{page: a}, {page: b}] = phones;
  for (const {page} of phones) assert.equal(await page.locator('#log .bubble').count(), 0);
  for (const {page, width, height, keyboard} of phones) {
    await heading(page, 'You’re matched');
    await assertPhoneLayout(page, width, 'Short chat at ' + width + 'px');
    await page.locator('#message').focus();
    await page.setViewportSize({width, height: keyboard});
    await assertPhoneLayout(page, width, 'Short chat with a resized layout viewport');
    await page.setViewportSize({width, height});
    await useVisualKeyboard(page, keyboard);
    await assertPhoneLayout(page, width, 'Short chat with a visual-only keyboard');
    await useVisualKeyboard(page, null);
  }
  await a.getByRole('img', {name: 'Your match’s country flag for Kenya'}).waitFor();
  assert.equal(await b.locator('#peerFlag').isVisible(), false);

  const history = Array.from({length: 8}, (_, index) =>
    'Message ' + (index + 1) + ' · ' + 'There is plenty to talk about when you find something in common. '.repeat(3));
  for (const [index, text] of history.entries()) await send(index % 2 ? a : b, text);
  for (const {page, width, height, keyboard} of phones) {
    await row(page, history[7]).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#log .bubble').length === 8);
    const thread = page.getByRole('log');
    await assertPhoneLayout(page, width, 'Long chat at ' + width + 'px');
    const scroll = await thread.evaluate(el => ({
      overflow: el.scrollHeight > el.clientHeight,
      gutter: el.offsetWidth - el.clientWidth,
      mode: getComputedStyle(el).overflowY,
    }));
    assert.equal(scroll.overflow, true);
    assert.equal(scroll.mode, 'auto');
    assert.ok(scroll.gutter > 0, 'The overflowing thread has a rendered scrollbar at ' + width + 'px.');
    await page.locator('#message').focus();
    await page.setViewportSize({width, height: keyboard});
    await assertPhoneLayout(page, width, 'Long chat with a resized layout viewport');
    await page.setViewportSize({width, height});
    await useVisualKeyboard(page, keyboard);
    await assertPhoneLayout(page, width, 'Long chat with a visual-only keyboard');
    await thread.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(await thread.evaluate(el => el.scrollTop > 0));
    await thread.focus();
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.querySelector('#log').scrollTop === 0);
    await assertPhoneLayout(page, width, 'After scrolling the thread to the oldest message');
    await page.getByRole('button', {name: 'Safety & privacy'}).click();
    const safety = page.getByRole('dialog', {name: 'Safety & privacy'});
    await safety.waitFor();
    assert.ok(await safety.evaluate(dialog => dialog.getBoundingClientRect().bottom <= window.visualViewport.height + window.visualViewport.offsetTop));
    await safety.getByRole('button', {name: 'Close'}).click();
  }

  await send(a, 'Sending at 320px with the keyboard open');
  await row(b, 'Sending at 320px with the keyboard open').waitFor();
  await send(b, 'Sending at 390px with the keyboard open');
  await row(a, 'Sending at 390px with the keyboard open').waitFor();
  await a.getByRole('button', {name: 'Leave', exact: true}).click();
  for (const {page} of phones) {
    await heading(page, 'Chat ended');
    assert.equal(await page.locator('#peerFlag').isVisible(), false);
    await useVisualKeyboard(page, null);
    await page.getByRole('button', {name: 'Find another match'}).click();
  }
  for (const {page} of phones) await heading(page, 'You’re matched');
  await useVisualKeyboard(b, phones[1].keyboard);
  await b.getByRole('button', {name: 'Report', exact: true}).click();
  const report = b.getByRole('dialog', {name: 'Report & leave'});
  await report.getByLabel('Reason for reporting').selectOption('spam');
  await report.getByRole('button', {name: 'Submit report & leave'}).click();
  for (const {page} of phones) await heading(page, 'Chat ended');
  await b.getByText('Report recorded.', {exact: false}).waitFor();
});

test('lobby sharing, choosing an available topic, typing, blocking and moderator review work end to end', {timeout: 120_000}, async t => {
  const browser = await chromium.launch({channel: process.env.CG_BROWSER_CHANNEL || undefined});
  t.after(() => browser.close());
  const secret = randomBytes(32).toString('hex');
  const server = await startLocal(0, {getModeratorSecret: () => secret});
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port;
  const [a, b] = await Promise.all([320,390].map(async width => {
    const context = await browser.newContext({viewport: {width, height: width === 320 ? 568 : 844}, isMobile: true, hasTouch: true});
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(url + '/?test=private#room', {waitUntil: 'domcontentloaded'});
    await page.locator('#online').waitFor();
    assert.equal(await page.locator('#online').textContent(), '0 online');
    assert.ok(await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight + 1 &&
      document.scrollingElement.scrollWidth <= innerWidth));
    return page;
  }));
  await a.evaluate(() => Object.defineProperty(navigator, 'share', {value: async data => { window.shared = data; }}));
  await a.getByRole('button', {name: 'Share Common Ground'}).click();
  assert.equal(await a.evaluate(() => window.shared.url), url + '/');
  await b.evaluate(() => {
    Object.defineProperty(navigator, 'share', {value: undefined});
    Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.copied = text; }}});
  });
  await b.locator('#share').click();
  assert.equal(await b.evaluate(() => window.copied), url + '/');
  await choose(a, 'Music');
  await choose(b, 'Football');
  await a.getByText('Someone is waiting in Football.', {exact: false}).waitFor();
  assert.equal(await a.locator('#queueCount').textContent(), '2 online');
  await a.getByRole('button', {name: 'Try Football'}).click();
  for (const page of [a,b]) await heading(page, 'You’re matched');
  assert.equal(await a.locator('#tag').textContent(), 'Football');
  const request = a.waitForRequest(r => r.url().endsWith('/api/state') && r.postDataJSON().typing);
  await a.fill('#message', 'private draft');
  assert.ok(!(await request).postData().includes('private draft'));
  await heading(b, 'Typing…');
  assert.equal(await b.locator('#log').innerText(), '');
  await a.locator('#send').click();
  await row(b, 'private draft').waitFor();
  await heading(b, 'You’re matched');
  await receipt(a, 'private draft', 'Delivered');
  for (const page of [a, b]) assert.equal(await page.locator('#log time').count(), 0);
  assert.equal(await row(b, 'private draft').innerText(), 'private draft');
  assert.deepEqual((await row(a, 'private draft').innerText()).split(/\s+/), ['private', 'draft', 'Delivered']);
  await a.locator('#block').click();
  await a.getByRole('button', {name: 'Block & leave'}).click();
  for (const page of [a,b]) await heading(page, 'Chat ended');
  await a.getByText('Match blocked.', {exact: false}).waitFor();
  const fresh = await a.context().newPage();
  await fresh.goto(url, {waitUntil: 'domcontentloaded'});
  await choose(fresh, 'Football');
  await b.locator('#again').click();
  for (const p of [fresh,b]) assert.equal((await nextState(p)).state, 'waiting');
  await fresh.locator('#leave').click();
  const c = await browser.newPage();
  await c.goto(url);
  await choose(c, 'Football');
  await heading(b, 'You’re matched');
  await b.locator('#report').click();
  await b.selectOption('#reason', 'spam');
  await b.locator('#infoBody .primary').click();
  await heading(b, 'Chat ended');

  const admin = await browser.newPage({viewport: {width: 320, height: 680}});
  await admin.goto(url + '/moderation.html');
  await admin.fill('#key', 'invalid');
  await admin.click('#signin button');
  await admin.getByText('Access denied.', {exact: false}).waitFor();
  assert.equal(await admin.locator('#panel').isVisible(), false);
  await admin.fill('#key', secret);
  await admin.click('#signin button');
  await admin.getByText('Spam or scam').waitFor();
  assert.equal(await admin.locator('#matches').innerText(), '2');
  assert.equal(await admin.locator('#reports li').count(), 1);
  assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await admin.evaluate(() => sessionStorage.length + localStorage.length), 0);
  await admin.getByRole('button', {name: 'Mark reviewed'}).click();
  await admin.getByText('No reports need review.').waitFor();
  await admin.selectOption('#queue', 'reviewed');
  await admin.getByRole('button', {name: 'Reopen'}).click();
  await admin.getByText('No reviewed reports.').waitFor();
  // A person outside a chat can reach the owner's private queue.
  const note = '<b>Unsafe behavior</b> & a request for review';
  await a.locator('#safety').click();
  await a.locator('#safetyText').fill(note);
  await useVisualKeyboard(a, 300);
  await a.locator('#safetyText').evaluate(el => el.scrollIntoView({block: 'center'}));
  const fits = await a.evaluate(() => {
    const top = visualViewport.offsetTop;
    const bottom = top + visualViewport.height;
    const close = document.querySelector('#closeInfo').getBoundingClientRect();
    const box = document.querySelector('#safetyText').getBoundingClientRect();
    return close.top >= top && box.top >= close.bottom && box.bottom <= bottom;
  });
  assert.ok(fits, 'Visible keyboard leaves the safety field and Close button accessible');
  await useVisualKeyboard(a, null);
  await a.getByRole('button', {name: 'Send safety note'}).click();
  await a.getByText('Your note is in the owner’s review queue.').waitFor();
  await a.locator('#closeInfo').click();
  await admin.selectOption('#queue', 'open');
  const item = admin.locator('#reports li').filter({hasText: 'Private safety note'});
  await item.waitFor();
  assert.equal(await item.locator('.note-text').textContent(), note);
  assert.equal(await item.locator('.note-text b').count(), 0);
  await item.getByRole('button', {name: 'Mark reviewed'}).click();
  await item.waitFor({state: 'hidden'});
  await admin.click('#logout');
  assert.equal(await admin.locator('#reports li').count(), 0);
  assert.equal(await admin.locator('#key').inputValue(), '');
});
