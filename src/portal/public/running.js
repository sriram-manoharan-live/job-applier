// "Running now" (SRI-126): every application run that is queued, filling or waiting at review, on the Apply and
// Applications pages, each with Open window and Cancel. Wherever the portal refuses because something is running, the
// refusal names those runs with Cancel too. Cancelling stops the run and closes its window; nothing is submitted, and
// the application can be resumed later.
import { el, request, say } from './api.js';

const POLL_MS = 1500;
const KINDS = { apply: 'New application', resume: 'Resume', refill: 'Re-fill', outside: 'Started outside the portal' };

/** How long since `since` (an ISO time): 45s, 3m 05s, 1h 02m. */
export function elapsed(since, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${pad(Math.floor(seconds / 60) % 60)}m`;
}

/** Who a run is for: company and title once known, else the job's host; its ATS and role. */
export function runLabel(run) {
  const who = [run.company ?? run.host ?? (run.appId ? run.appId.slice(0, 8) : 'new application'), run.title].filter(Boolean).join(', ');
  const extra = [run.ats, run.role && `role ${run.role}`, run.mode === 'live' ? 'Real application' : 'Dry run'].filter(Boolean).join(' · ');
  return `${KINDS[run.kind] ?? 'Run'}: ${who}${extra ? ` (${extra})` : ''}`;
}

/** Where a run is, in words; a queued one says what it waits for, by name. */
export function runState(run, all = []) {
  if (run.stopping) return 'Cancelling…';
  if (run.state === 'queued') {
    const names = (run.waitingFor ?? []).map((id) => all.find((other) => other.id === id)).filter(Boolean).map(runLabel);
    const why = names.length ? `waits for ${names.join('; ')}` : (run.waitingFor ?? []).length ? 'waits for a run on the same site' : 'waits for a free slot';
    return `Queued #${run.position}: ${why}`;
  }
  if (run.state === 'at-review') return 'Stopped at review: its window is open for you';
  return run.step ? `Filling, at ${run.step}` : 'Starting';
}

/**
 * One run with Open window and Cancel; `changed` runs after either acts. `update` redraws it in place, so a poll never
 * takes the focus off its buttons or the message under it.
 */
function runRow(run, all, changed) {
  const status = el('span', { class: 'run-result', role: 'status' });
  const label = el('span', { class: 'run-label' });
  const state = el('span', { class: 'run-state' });
  const time = el('span', { class: 'run-elapsed' });
  const open = el('button', { type: 'button', class: 'run-open', text: 'Open window' });
  const cancel = el('button', { type: 'button', class: 'run-cancel' });
  const node = el('li', { class: 'run', id: `run-${run.id}` }, label, state, time, open, cancel, status);
  let cancelling = false;
  const update = (current, others) => {
    node.dataset['state'] = current.state;
    label.textContent = runLabel(current);
    state.textContent = runState(current, others);
    time.textContent = elapsed(current.startedAt ?? current.queuedAt);
    open.disabled = !current.window || cancelling;
    open.title = current.window ? '' : current.kind === 'outside'
      ? 'Its window belongs to the program that started it' : 'The window opens once the run has started its browser';
    cancel.textContent = current.stopping ? 'Cancelling…' : 'Cancel';
    cancel.disabled = Boolean(current.stopping) || cancelling;
    cancel.setAttribute('aria-label', `Cancel ${runLabel(current)}`);
    open.setAttribute('aria-label', `Open the window of ${runLabel(current)}`);
  };
  update(run, all);
  open.addEventListener('click', () => {
    request('POST', `/api/jobs/${run.id}/focus`).then(() => say(status, 'Window brought to the front.'), (error) => say(status, error.message, true));
  });
  cancel.addEventListener('click', () => {
    cancelling = cancel.disabled = open.disabled = true;
    say(status, 'Cancelling…');
    request('POST', `/api/jobs/${run.id}/cancel`).then(() => {
      say(status, 'Cancelled: nothing was submitted. You can resume it later.');
      changed();
    }, (error) => {
      say(status, error.message, true);
      cancelling = cancel.disabled = false;
    });
  });
  return { node, update };
}

/** The runs as a list, each with its controls. */
export function runList(runs, changed = () => undefined) {
  return el('ul', { class: 'runs' }, ...runs.map((run) => runRow(run, runs, changed).node));
}

/** Shows an error; a refusal because of runs going names them, each with Cancel there. */
export function sayError(node, error, changed) {
  say(node, error.message, true);
  if (error.runs?.length) node.append(runList(error.runs, changed));
}

/** The "Running now" panel: hidden until shown, it polls while shown. */
export function runningPanel(root) {
  const list = el('div', { id: 'running-list' });
  const note = el('p', { class: 'note', id: 'running-limit' });
  const rows = el('ul', { class: 'runs' });
  const empty = el('p', { class: 'empty', text: 'Nothing is running.' });
  const failed = el('p', { class: 'error', role: 'alert' });
  root.replaceChildren(el('h2', { id: 'running-title', text: 'Running now' }), note, list);
  const show = (node) => { if (list.firstChild !== node) list.replaceChildren(node); };
  /** The rows drawn, by run ID: kept while their run is listed, so a poll updates them in place. */
  const drawn = new Map();
  let timer;
  let shown = false;
  async function refresh() {
    try {
      const { runs, limit } = await request('GET', '/api/jobs');
      note.textContent = `Up to ${limit} applications fill at once; one waiting at review does not count.`;
      for (const [id, row] of drawn) {
        if (runs.some((run) => run.id === id)) continue;
        row.node.remove();
        drawn.delete(id);
      }
      runs.forEach((run, index) => {
        const row = drawn.get(run.id) ?? runRow(run, runs, () => void refresh());
        drawn.set(run.id, row);
        row.update(run, runs);
        // In the order listed; a row already in place is not moved, which would take the focus off it.
        if (rows.children[index] !== row.node) rows.insertBefore(row.node, rows.children[index] ?? null);
      });
      show(runs.length ? rows : empty);
    } catch (error) {
      failed.textContent = error.message;
      show(failed);
    }
  }
  const tick = async () => {
    await refresh();
    if (shown) timer = setTimeout(tick, POLL_MS);
  };
  return {
    refresh,
    show(visible) {
      root.hidden = !visible;
      if (visible === shown) return;
      shown = visible;
      window.clearTimeout(timer);
      if (visible) void tick();
    },
  };
}
