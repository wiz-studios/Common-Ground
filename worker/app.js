const $ = id => document.getElementById(id);
const options = Array.from(document.querySelectorAll('input[name="topic"]'));
const ideas = new Map(options.map(input => [input.value, input.dataset]));
const storageKey = 'common-ground.session';
let saved;
try { saved = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
const token = /^[a-f0-9]{64}$/.test(saved?.token) ? saved.token :
  Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');

let topic, room = null, after = 0, delivered = 0;
let active = false, closing = false, timer, version = 0, pollingVersion = -1;
const outgoing = new Map();
const dialog = $('info');
const countryNames = new Intl.DisplayNames('en', { type: 'region' });

function setPeerFlag(country) {
  const flag = $('peerFlag');
  if (!/^[A-Z]{2}$/.test(country ?? '')) {
    flag.hidden = true;
    flag.removeAttribute('src');
    flag.alt = '';
    return;
  }
  const path = '/flags/' + country.toLowerCase() + '.svg';
  if (flag.getAttribute('src') === path) return;
  flag.alt = 'Your match’s country flag for ' + countryNames.of(country);
  flag.src = path;
  flag.hidden = false;
}

function remember() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({token, topic: active ? topic : null, room}));
  } catch { /* The current page can still chat with storage disabled. */ }
}
function set(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}
function say(id, value) {
  set(id, value);
  $(id).hidden = !value;
}
function fitChatViewport() {
  if ($('chat').hidden) return;
  // Some mobile browsers only shrink the visual viewport when the keyboard opens.
  const viewport = window.visualViewport;
  const log = $('log');
  const followLatest = log.scrollHeight - log.scrollTop - log.clientHeight < 75;
  const height = viewport?.height ?? window.innerHeight;
  const style = document.documentElement.style;
  document.body.classList.toggle('compact-chat', height <= 420);
  style.setProperty('--chat-height', height + 'px');
  style.setProperty('--chat-top', (viewport?.offsetTop ?? 0) + 'px');
  if (followLatest) log.scrollTop = log.scrollHeight;
}

function view(inChat) {
  $('lobby').hidden = inChat;
  $('chat').hidden = !inChat;
  document.body.classList.toggle('chat-screen', inChat);
  fitChatViewport();
}
function plan(ms) {
  clearTimeout(timer);
  if (active && !closing) timer = setTimeout(poll, ms);
}
async function api(action, fields = {}) {
  let response;
  try {
    response = await fetch('/api/' + action, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token, ...fields}), signal: AbortSignal.timeout(6500)
    });
  } catch {
    throw Error('Connection interrupted. Try again when you’re connected.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const error = Error(body?.error || 'Chat is temporarily unavailable. Try again.');
    error.status = response.status;
    throw error;
  }
  return body;
}

function exit(info) {
  active = false;
  closing = false;
  version++;
  clearTimeout(timer);
  room = null;
  setPeerFlag(null);
  after = delivered = 0;
  remember();
  outgoing.clear();
  $('log').replaceChildren();
  $('message').value = '';
  $('send').disabled = true;
  $('live').hidden = true;
  $('empty').hidden = false;
  $('report').hidden = true;
  $('again').hidden = false;
  $('leave').disabled = false;
  if (dialog.open && dialog.dataset.kind === 'report') dialog.close();
  set('state', 'Chat ended');
  set('leave', 'Back to topics');
  set('emptyTitle', 'That chat has ended');
  set('emptyInfo', info);
  $('emptyIcon').setAttribute('href', '#icon-casual');
  $('state').focus({preventScroll: true});
}

// Keep each message’s nonce and its bubble together, even if the response is lost.
function bubble(text, mine) {
  const node = document.createElement('div');
  node.className = mine ? 'bubble mine' : 'bubble';
  const content = document.createElement('span');
  content.textContent = text;
  node.append(content);
  $('log').append(node);
  return node;
}
function outgoingMessage(text, nonce) {
  const node = bubble(text, true);
  const receipt = document.createElement('div');
  receipt.className = 'receipt';
  const status = document.createElement('small');
  const retry = document.createElement('button');
  retry.className = 'retry';
  retry.textContent = 'Retry';
  retry.hidden = true;
  const note = document.createElement('small');
  note.hidden = true;
  const entry = {node, status, retry, note, text, nonce, id: null};
  retry.onclick = () => transmit(entry);
  receipt.append(status, retry);
  node.append(receipt, note);
  outgoing.set(nonce, entry);
  return entry;
}
function position(node, id) {
  node.dataset.id = id;
  const following = Array.from($('log').children).find(other =>
    other !== node && (!other.dataset.id || Number(other.dataset.id) > id));
  if (node.nextElementSibling !== (following || null)) $('log').insertBefore(node, following || null);
}
function updateReceipt(entry) {
  const label = entry.id <= delivered ? 'Delivered' : 'Sent';
  if (entry.status.textContent !== label) entry.status.textContent = label;
}
function confirm(entry, id) {
  if (entry.id === null) position(entry.node, id);
  entry.id = id;
  entry.retry.hidden = true;
  entry.note.hidden = true;
  updateReceipt(entry);
}
function add(message) {
  if (message.mine) {
    const entry = outgoing.get(message.nonce) || outgoingMessage(message.text, message.nonce);
    confirm(entry, message.id);
  } else {
    position(bubble(message.text, false), message.id);
  }
}
async function transmit(entry) {
  if (!active || !room || closing || entry.id !== null || entry.status.textContent === 'Sending') return;
  const seq = version;
  entry.status.textContent = 'Sending';
  entry.retry.hidden = true;
  entry.note.hidden = true;
  try {
    const result = await api('send', {room, text: entry.text, nonce: entry.nonce});
    if (seq === version) confirm(entry, result.id);
  } catch (error) {
    if (seq !== version || entry.id !== null) return;
    entry.status.textContent = 'Not sent';
    entry.retry.hidden = false;
    entry.note.textContent = error.message;
    entry.note.hidden = false;
  }
}

async function poll() {
  const seq = version;
  if (!active || closing || pollingVersion === seq) return;
  pollingVersion = seq;
  try {
    const state = await api('state', {room, after});
    if (seq !== version || closing) return;
    if (state.state === 'ended') {
      exit(room ? 'Your match left or the reconnection window expired.' : 'Your search expired. You can look for another match.');
      return;
    }
    if (state.state === 'waiting') {
      set('state', 'Finding a match');
      plan(1800);
      return;
    }
    if ($('live').hidden) {
      topic = state.topic;
      room = state.room;
      remember();
      set('tag', ideas.get(topic).label);
      set('prompt', ideas.get(topic).prompt);
      set('leave', 'Leave');
      $('empty').hidden = true;
      $('live').hidden = false;
      $('report').hidden = false;
    }
    setPeerFlag(state.peerCountry);
    set('state', state.reconnecting ? 'Your match is reconnecting…' : 'You’re matched');
    delivered = Math.max(delivered, state.peerAck);
    const log = $('log');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 75;
    for (const message of state.messages) {
      add(message);
      // Only the next poll acknowledges the messages this browser processed.
      after = message.id;
    }
    for (const entry of outgoing.values()) if (entry.id !== null) updateReceipt(entry);
    if (nearBottom && state.messages.length) log.scrollTop = log.scrollHeight;
    plan(document.hidden ? 2500 : 1200);
  } catch (error) {
    if (seq !== version || closing) return;
    if (error.status === 409) {
      exit('Your session is no longer in this chat.');
      return;
    }
    set('state', 'Reconnecting…');
    plan(2200);
  } finally {
    if (pollingVersion === seq) pollingVersion = -1;
  }
}
function enter(t, previousRoom = null) {
  version++;
  topic = t;
  room = previousRoom;
  setPeerFlag(null);
  after = delivered = 0;
  active = true;
  closing = false;
  outgoing.clear();
  $('log').replaceChildren();
  $('message').value = '';
  $('send').disabled = true;
  set('tag', ideas.get(t).label);
  set('state', room ? 'Reconnecting…' : 'Finding a match');
  set('emptyTitle', room ? 'Reconnecting to your chat' : 'Waiting for another person');
  set('emptyInfo', room ? 'Checking your session…' : 'You’ll connect when someone else chooses ' + ideas.get(t).label + '.');
  set('leave', room ? 'Leave' : 'Cancel search');
  $('emptyIcon').setAttribute('href', '#icon-signal');
  $('leave').disabled = $('report').disabled = false;
  $('empty').hidden = false;
  $('live').hidden = $('report').hidden = $('again').hidden = true;
  say('chatMsg', '');
  view(true);
  remember();
  $('state').focus({preventScroll: true});
  poll();
}
async function start(t) {
  $('joinButton').disabled = $('again').disabled = true;
  say('lobbyMsg', '');
  try {
    await api('join', {topic: t, adult: $('adult').checked});
    enter(t);
  } catch (error) {
    view(false);
    say('lobbyMsg', error.message);
  } finally {
    $('joinButton').disabled = $('again').disabled = false;
  }
}
function showTopics() {
  view(false);
  options.find(option => option.checked)?.focus({preventScroll: true});
}
$('join').onsubmit = event => {
  event.preventDefault();
  start(new FormData(event.target).get('topic'));
};
$('again').onclick = () => start(topic);
async function endChat(reason, reportNote) {
  if (!active || closing) return;
  const waiting = room === null;
  closing = true;
  clearTimeout(timer);
  $('leave').disabled = $('report').disabled = true;
  try {
    if (reason) await api('report', {room, reason});
    else await api('leave', {room});
    exit(reason ? 'Report recorded. You’ve left the conversation.' : 'You left the conversation.');
    if (waiting) showTopics();
  } catch (error) {
    if (reportNote) reportNote.textContent = error.message;
    else if (waiting) set('emptyInfo', error.message);
    else say('chatMsg', error.message);
    closing = false;
    plan(0);
  } finally {
    $('leave').disabled = $('report').disabled = false;
  }
}
$('leave').onclick = () => active ? endChat() : showTopics();
function updateSend() {
  $('send').disabled = !$('message').value.trim();
}
$('message').oninput = updateSend;
$('compose').onsubmit = event => {
  event.preventDefault();
  const text = $('message').value.trim();
  if (!text || !room || !active || closing) return;
  const entry = outgoingMessage(text, crypto.randomUUID());
  $('message').value = '';
  updateSend();
  $('log').scrollTop = $('log').scrollHeight;
  transmit(entry);
};
window.addEventListener('resize', fitChatViewport);
window.visualViewport?.addEventListener('resize', fitChatViewport);
window.visualViewport?.addEventListener('scroll', fitChatViewport);
window.addEventListener('online', () => plan(0));
window.addEventListener('offline', () => { if (active) set('state', 'Reconnecting…'); });

function modal(title, build, kind = 'info') {
  set('infoTitle', title);
  dialog.dataset.kind = kind;
  $('infoBody').replaceChildren();
  build($('infoBody'));
  if (!dialog.open) dialog.showModal();
}
function paragraph(parent, text) {
  const p = document.createElement('p');
  p.textContent = text;
  parent.append(p);
}
function helpSection(parent, title, text) {
  const heading = document.createElement('h3');
  heading.textContent = title;
  parent.append(heading);
  paragraph(parent, text);
}
$('closeInfo').onclick = () => dialog.close();
$('safety').onclick = () => modal('Safety & privacy', el => {
  helpSection(el, 'Chat safely', 'Common Ground is for adults 18 and over. Keep your address, contact details, and payment information out of chat. Leave whenever you want. Use Report for harassment, unwanted sexual messages, scams, or if you think your match is under 18.');
  helpSection(el, 'What your match sees', 'Your match sees your topic and messages. When we can estimate the country of your internet connection, your match sees its flag. Matching uses your topic. Common Ground uses a random session key to reconnect you and processes messages as readable text.');
  helpSection(el, 'What we keep', 'Leaving, reporting, or detected room expiry clears the conversation. We clear country codes when a chat closes. Abandoned messages and idle sessions are eligible for cleanup after one hour. Reports keep the reason, room ID, session identifiers, and time. They become eligible for deletion after 30 days.');
});
$('help').onclick = () => modal('How it works', el => {
  paragraph(el, 'Choose a topic and confirm you’re at least 18. Common Ground pairs you with one person who chose the same topic. You can wait or cancel your search.');
  paragraph(el, 'If you lose your connection, return to the same tab within 45 seconds of your last check-in to try to rejoin the conversation. Delivered means the other browser received your message.');
});
$('report').onclick = () => modal('Report & leave', el => {
  paragraph(el, 'Reporting ends the chat for both people and prevents these two sessions from matching again while the report is kept. The report records the reason. The conversation is deleted.');
  const form = document.createElement('form');
  const label = document.createElement('label');
  label.htmlFor = 'reason';
  label.textContent = 'Reason for reporting';
  const select = document.createElement('select');
  select.id = 'reason';
  select.name = 'reason';
  select.required = true;
  select.add(new Option('Choose a reason', '', true, true));
  for (const [value, text] of Object.entries({
    harassment: 'Harassment',
    sexual: 'Unwanted sexual messages',
    spam: 'Spam or scam',
    underage: 'I think my match is under 18',
    other: 'Other',
  })) {
    select.add(new Option(text, value));
  }
  const button = document.createElement('button');
  button.className = 'primary';
  button.textContent = 'Submit report & leave';
  const note = document.createElement('p');
  note.className = 'error';
  note.setAttribute('role', 'status');
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    note.textContent = '';
    try {
      await endChat(select.value, note);
    } finally {
      button.disabled = false;
    }
  };
  form.append(label, select, button, note);
  el.append(form);
}, 'report');

if (ideas.has(saved?.topic) && saved.token === token) {
  $('adult').checked = true;
  options.find(option => option.value === saved.topic).checked = true;
  enter(saved.topic, saved.room);
} else {
  remember();
}
