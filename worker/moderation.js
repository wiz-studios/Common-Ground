const $ = id => document.getElementById(id);
const reasons = {
  harassment: 'Harassment', sexual: 'Unwanted sexual messages', spam: 'Spam or scam',
  note: 'Private safety note', underage: 'Possible underage participant', other: 'Other',
};
let key = '';
let page = 0;
let current;
const duration = value => {
  if (value === null) return 'No data';
  const seconds = Math.round(value / 1000);
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
};

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}
function signOut() {
  current?.abort();
  key = '';
  page = 0;
  $('key').value = '';
  $('panel').hidden = $('logout').hidden = true;
  $('signin').hidden = false;
  $('queue').value = 'open';
  $('reports').replaceChildren();
  for (const name of ['onlineNow', 'matches', 'wait', 'duration']) $(name).textContent = '';
  notice('');
  $('key').focus();
}

function renderReport(report) {
  const row = document.createElement('li');
  const details = document.createElement('div');
  const label = document.createElement('strong');
  label.textContent = reasons[report.reason] || 'Other';
  const time = document.createElement('time');
  const date = new Date(report.ts);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleString();
  const reference = document.createElement('small');
  reference.textContent = 'Report ' + report.room.slice(0, 8);
  details.append(label, time, reference);
  if (report.reason === 'note') {
    const text = document.createElement('p');
    text.className = 'note-text';
    text.textContent = report.note;
    details.append(text);
  }
  const action = document.createElement('button');
  const open = report.reviewed_at === null;
  action.textContent = open ? 'Mark reviewed' : 'Reopen';
  action.className = 'ghost';
  action.onclick = () => load({kind: report.reason === 'note' ? 'note' : 'report', room: report.room, reviewed: open});
  row.append(details, action);
  return row;
}

async function load(change) {
  current?.abort();
  const controller = current = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
  const headers = {Authorization: 'Bearer ' + key};
  const controls = document.querySelectorAll('main button, main select');
  controls.forEach(button => button.disabled = true);
  notice('Updating…');
  async function request(path, options = {}) {
    const response = await fetch('/api/moderation' + path, {
      signal, cache: 'no-store', redirect: 'error', headers, ...options,
    });
    if (response.status === 401) {
      signOut();
      notice('Access denied. Check your moderator key.', true);
      throw new Error();
    }
    if (!response.ok) throw new Error();
    return response.json();
  }
  try {
    if (change) {
      await request('', {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
        body: JSON.stringify(change)});
      if (page && $('reports').childElementCount === 1) page--;
    }
    const data = await request('?queue=' + $('queue').value + '&page=' + page);
    if (signal.aborted) return;
    $('signin').hidden = true;
    $('panel').hidden = $('logout').hidden = false;
    $('onlineNow').textContent = data.metrics.online.toLocaleString();
    $('matches').textContent = data.metrics.matches.toLocaleString();
    $('wait').textContent = duration(data.metrics.averageWaitMs);
    $('duration').textContent = duration(data.metrics.averageDurationMs);
    $('reports').replaceChildren(...data.reports.map(renderReport));
    $('emptyQueue').hidden = !!data.reports.length;
    $('emptyQueue').textContent = $('queue').value === 'open' ? 'No reports need review.' : 'No reviewed reports.';
    $('page').textContent = 'Page ' + (page + 1);
    document.querySelector('nav').hidden = !page && !data.more;
    $('previous').disabled = !page;
    $('next').disabled = !data.more;
    notice('Updated at ' + new Date().toLocaleTimeString());
  } catch {
    if (!controller.signal.aborted) {
      $('reports').replaceChildren();
      $('emptyQueue').hidden = true;
      document.querySelector('nav').hidden = true;
      notice('Couldn’t load current data. Try again.', true);
    }
  } finally {
    if (current === controller) controls.forEach(button => {
      if (!['previous','next'].includes(button.id)) button.disabled = false;
    });
  }
}
$('signin').onsubmit = event => {
  event.preventDefault();
  key = $('key').value.trim();
  $('key').value = '';
  load();
};
$('logout').onclick = signOut;
$('queue').onchange = () => { page = 0; load(); };
$('refresh').onclick = () => load();
$('next').onclick = () => { page++; load(); };
$('previous').onclick = () => { page--; load(); };
window.addEventListener('pagehide', signOut);
