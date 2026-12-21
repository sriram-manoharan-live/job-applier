// The portal page: the board of applications by status and one application's detail. It talks only to its own
// origin, renders every value with textContent (never as HTML) and keeps all logic in view.ts, which is unit
// tested. Erasable TypeScript only: the portal strips the types and serves this file as JavaScript.
import {
  allowedMoves, atsOptions, badgesFor, canResume, canWithdraw, filterApplications, groupByStatus, nextFocus, NO_FILTERS,
  parseRoute, pendingItems, roleOptions, safeJobUrl, screenshotItems, statusCounts, statusLabel, summaryText,
  timelineItems, formatWhen, routeHref, hasAnswerPanel,
} from './view.ts';
import { assistPanel } from './assist.js';
import { answersBank } from './answers.js';
import { applyPage } from './apply.js';
import { loadSession } from './api.js';
import { followJob, questionsForm, refill } from './pending.js';
import { profileEditor } from './profile.js';
import { runningPanel, sayError } from './running.js';
import type { Filters, Lifecycle, Question, Route, Screenshot, Summary, TimelineEvent } from './view.ts';

interface Session extends Lifecycle {
  csrf: string;
  mode: string;
  dryRun: boolean;
  /** The portal's profile is a dummy one: every run is a dry run (SRI-127). */
  dummy?: boolean;
  /** R56: live AI answers are on in config.json. */
  liveAnswers?: boolean;
}

interface Detail {
  application: Summary & { events: TimelineEvent[] };
  /** Filled from an older profile than the current one. */
  profileChanged: boolean;
  /** Not yet submitted or closed: still open to answers and a re-fill. */
  open: boolean;
  progress: { pendingQuestions: Question[]; finished: boolean } | null;
  screenshots: Screenshot[];
}

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const ui = {
  mode: byId('mode'),
  error: byId('error'),
  actionStatus: byId('action-status'),
  controls: byId('controls'),
  statusFilters: byId('status-filters'),
  ats: byId<HTMLSelectElement>('ats-filter'),
  role: byId<HTMLSelectElement>('role-filter'),
  text: byId<HTMLInputElement>('text-filter'),
  clear: byId<HTMLButtonElement>('clear-filters'),
  showBoard: byId<HTMLButtonElement>('show-board'),
  showTable: byId<HTMLButtonElement>('show-table'),
  summary: byId('summary'),
  board: byId('board'),
  table: byId('table'),
  detail: byId('detail'),
  viewer: byId<HTMLDialogElement>('viewer'),
  viewerImage: byId<HTMLImageElement>('viewer-image'),
  viewerCaption: byId('viewer-caption'),
  viewerClose: byId<HTMLButtonElement>('viewer-close'),
  banner: byId('dry-run'),
  jobStatus: byId('job-status'),
  apply: byId('view-apply'),
  profile: byId('view-profile'),
  answers: byId('view-answers'),
  running: byId('running-now'),
};

/** The views beside the board, by the page's hash. */
const OTHER_VIEWS = ['apply', 'profile', 'answers'] as const;
let dummyProfile = false;
let editor: { load: () => Promise<void> };
let bank: { load: () => Promise<void> };
let applier: { load: () => Promise<void> };
/** "Running now" (SRI-126): on the Apply and Applications pages. */
let running: { show: (visible: boolean) => void; refresh: () => Promise<void> };

let session: Session;
let applications: Summary[] = [];
let filters: Filters = NO_FILTERS;
/** Bumped on every render, so a slow detail load never draws over a newer view. */
let generation = 0;

/** A refusal; one because of runs going names them (SRI-126). */
class ApiError extends Error {
  runs: unknown[];
  constructor(message: string, runs: unknown) {
    super(message);
    this.runs = Array.isArray(runs) ? runs : [];
  }
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' };
  if (method !== 'GET') {
    init.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf };
    init.body = JSON.stringify(body ?? {});
  }
  const response = await fetch(path, init);
  const data = await response.json().catch(() => ({})) as { error?: unknown; runs?: unknown };
  if (!response.ok) throw new ApiError(typeof data.error === 'string' ? data.error : `Request failed (${response.status})`, data.runs);
  return data as T;
}

/** An element with attributes and children; strings become text nodes, never markup. Controls never take browser autofill (SRI-124). */
function el(tag: string, attributes: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const element = document.createElement(tag);
  if (['form', 'input', 'textarea', 'select'].includes(tag)) element.setAttribute('autocomplete', 'off');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

/** The mode of the run started or followed from this page (SRI-127); null until one has. */
let runMode: string | null = null;

/** The banner and the header say what the current run does; a dummy profile is always a dry run. */
function showBanner(): void {
  const dry = dummyProfile || runMode === 'dry-run';
  ui.banner.hidden = !dry;
  ui.banner.textContent = dummyProfile
    ? 'DRY-RUN: the dummy profile is loaded; nothing will be submitted.'
    : 'DRY-RUN: nothing will be submitted.';
  ui.mode.textContent = dummyProfile ? 'DRY RUN: nothing will be submitted'
    : runMode === 'live' ? 'This run: Real application. It stops at review; nothing is sent until you confirm.'
      : runMode === 'dry-run' ? 'This run: Dry run. Nothing will be submitted.'
        : 'Choose Dry run or Real application on the Apply page.';
}

interface Job { id: string; appId: string | null; mode?: string }

/** Follows a run (by default the one asked for last), and shows the mode it runs in. */
async function follow(started?: Job): Promise<Job | null> {
  void running?.refresh();
  const job = await followJob(ui.jobStatus, started) as Job | null;
  if (job?.mode) { runMode = job.mode as string; showBanner(); }
  return job;
}

function showError(message: string): void {
  ui.error.textContent = message;
  ui.error.hidden = !message;
}

function badges(application: Summary): HTMLElement[] {
  const flags = badgesFor(application).map(({ kind, label }) => el('span', { class: `badge badge-${kind}` }, label));
  if (application.profileChanged) flags.push(el('span', { class: 'badge badge-profile-changed' }, 'Profile changed since fill'));
  return flags;
}

function renderFilters(): void {
  const counts = statusCounts(applications, session.statuses);
  ui.statusFilters.replaceChildren(el('legend', {}, 'Status'), ...session.statuses.map((status) => {
    const box = el('input', { type: 'checkbox', value: status }) as HTMLInputElement;
    box.checked = filters.statuses.includes(status);
    return el('label', { class: 'status-filter' }, box, ` ${statusLabel(status)} (${counts[status]})`);
  }));
  const selected = filters.ats;
  ui.ats.replaceChildren(el('option', { value: '' }, 'All'), ...atsOptions(applications).map((ats) => el('option', { value: ats }, ats)));
  ui.ats.value = selected;
  ui.role.replaceChildren(el('option', { value: '' }, 'All'), ...roleOptions(applications).map((role) => el('option', { value: role }, role)));
  ui.role.value = filters.role;
}

function readFilters(): void {
  const checked = [...ui.statusFilters.querySelectorAll<HTMLInputElement>('input:checked')].map((box) => box.value);
  filters = { statuses: checked, ats: ui.ats.value, role: ui.role.value, text: ui.text.value };
  render();
}

function card(application: Summary, column: number, row: number): HTMLElement {
  const link = el('a', {
    class: 'card', href: routeHref({ view: 'detail', appId: application.appId }),
    'data-column': String(column), 'data-row': String(row),
  },
  el('strong', { class: 'company' }, application.company),
  el('span', { class: 'title' }, application.title ?? 'Untitled role'),
  el('span', { class: 'meta' }, application.ats, ' · ', el('time', { datetime: application.updatedAt }, formatWhen(application.updatedAt))),
  ...(application.role ? [el('span', { class: 'role' }, `Role: ${application.role}`)] : []),
  ...badges(application));
  return el('li', { role: 'listitem' }, link);
}

function renderBoard(shown: Summary[]): void {
  const columns = groupByStatus(shown, session.statuses);
  ui.board.replaceChildren(...columns.map(({ status, label, applications: cards }, column) => {
    const heading = `column-${status}`;
    return el('section', { class: 'column', 'aria-labelledby': heading, 'data-status': status },
      el('h2', { id: heading }, label, ' ', el('span', { class: 'count' }, String(cards.length)), el('span', { class: 'visually-hidden' }, ' applications')),
      el('ul', { role: 'list' }, ...cards.map((application, row) => card(application, column, row))));
  }));
}

function onBoardKey(event: KeyboardEvent): void {
  const target = event.target as HTMLElement;
  if (!target.classList.contains('card')) return;
  const sizes = [...ui.board.querySelectorAll('.column ul')].map((list) => list.children.length);
  const next = nextFocus(sizes, { column: Number(target.dataset['column']), row: Number(target.dataset['row']) }, event.key);
  if (!next) return;
  event.preventDefault();
  ui.board.querySelector<HTMLElement>(`.card[data-column="${next.column}"][data-row="${next.row}"]`)?.focus();
}

function renderTable(shown: Summary[]): void {
  const head = el('tr', {}, ...['Company', 'Title', 'ATS', 'Role', 'Status', 'Updated'].map((name) => el('th', { scope: 'col' }, name)));
  const rows = shown.map((application) => el('tr', {},
    el('th', { scope: 'row' }, el('a', { href: routeHref({ view: 'detail', appId: application.appId }) }, application.company)),
    el('td', {}, application.title ?? 'Untitled role'),
    el('td', {}, application.ats),
    el('td', {}, application.role ?? '—'),
    el('td', {}, statusLabel(application.status), ...badges(application)),
    el('td', {}, el('time', { datetime: application.updatedAt }, formatWhen(application.updatedAt)))));
  ui.table.replaceChildren(el('table', {}, el('caption', {}, 'Applications, newest first'), el('thead', {}, head), el('tbody', {}, ...rows)));
}

function section(title: string, ...children: Node[]): HTMLElement {
  const id = `detail-${title.toLowerCase().replaceAll(' ', '-')}`;
  return el('section', { 'aria-labelledby': id }, el('h3', { id }, title), ...children);
}

/**
 * Runs an action once: its controls are disabled until it settles, so a double click cannot send it twice. Then
 * reloads the list and the detail (which puts focus on the heading) and says what happened in the page-wide live
 * region (one that already exists, so screen readers announce it). A failed refresh is not a failed action.
 */
async function act(appId: string, done: string, action: () => Promise<unknown>): Promise<void> {
  const controls = [...ui.detail.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')];
  const busy = (on: boolean) => {
    for (const control of controls) control.disabled = on;
    ui.detail.setAttribute('aria-busy', String(on));
  };
  busy(true);
  ui.actionStatus.textContent = '';
  const mine = generation; // the view the action was started from
  let acted = false;
  try {
    await action();
    acted = true;
    await Promise.all([loadApplications(), renderDetail(appId, mine)]);
    if (mine === generation) ui.actionStatus.textContent = done;
  } catch (error) {
    const { message } = error as Error;
    if (mine !== generation) return;
    // A refusal because of runs going names them, with Cancel there (SRI-126).
    if (acted) ui.actionStatus.textContent = `${done}, but the page could not refresh: ${message}`;
    else sayError(ui.actionStatus, error, () => void running.refresh());
  } finally {
    busy(false);
  }
}

const mark = (appId: string, status: string, note: string) =>
  api(`/api/applications/${appId}/status`, 'POST', { status, ...(note && { note }) });

/**
 * Starts the one background job (resume or re-fill). Its status follows live in the page; when it ends, the list and
 * the application's detail are drawn again, unless the user has moved on.
 */
async function runJob(appId: string, begin: () => Promise<{ job: Job }>): Promise<void> {
  const { job } = await begin();
  void follow(job).then(() => refreshAfterJob(appId));
}

async function refreshAfterJob(appId: string): Promise<void> {
  try {
    const route = parseRoute(location.hash);
    await loadApplications();
    if (route.view === 'detail' && route.appId === appId) await renderDetail(appId);
  } catch (error) {
    showError((error as Error).message);
  }
}

const resumeJob = (appId: string) => runJob(appId, () => api<{ job: Job }>(`/api/applications/${appId}/resume`, 'POST'));

function actions(detail: Detail): HTMLElement {
  const { application, progress } = detail;
  const { appId } = application;
  const lifecycle: Lifecycle = session;
  const parts: Node[] = [];
  const moves = allowedMoves(application.status, lifecycle);
  if (moves.length) {
    const select = el('select', { id: 'mark-status' }, ...moves.map((next) => el('option', { value: next }, statusLabel(next)))) as HTMLSelectElement;
    const note = el('input', { id: 'mark-note', type: 'text', maxlength: '500' }) as HTMLInputElement;
    const form = el('form', { id: 'mark-form' },
      el('label', { for: 'mark-status' }, 'Mark as '), select, ' ',
      el('label', { for: 'mark-note' }, 'Note (optional) '), note, ' ',
      el('button', { type: 'submit' }, 'Mark status'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void act(appId, `Marked as ${statusLabel(select.value)}`, () => mark(appId, select.value, note.value.trim()));
    });
    parts.push(form);
  }
  const buttons = el('p', { class: 'buttons' });
  if (detail.profileChanged) {
    // Filled from an older profile, a resume would be refused: the re-fill is the way on.
    const again = el('button', { type: 'button', id: 'refill' }, 'Re-fill from the current profile');
    again.addEventListener('click', () => void act(appId, 'Re-fill started', () => runJob(appId, () => refill(appId))));
    buttons.append(again, ' ');
  } else if (detail.open && canResume(application.status, progress)) {
    const resume = el('button', { type: 'button', id: 'resume' }, 'Resume application');
    resume.addEventListener('click', () => void act(appId, 'Resume started', () => resumeJob(appId)));
    buttons.append(resume, ' ');
  }
  if (canWithdraw(application.status, lifecycle)) {
    const withdraw = el('button', { type: 'button', id: 'withdraw' }, 'Withdraw…');
    const confirm = el('button', { type: 'button', id: 'withdraw-confirm', hidden: '' }, 'Confirm withdraw');
    const cancel = el('button', { type: 'button', id: 'withdraw-cancel', hidden: '' }, 'Cancel');
    const asking = (on: boolean) => {
      withdraw.hidden = on;
      confirm.hidden = !on;
      cancel.hidden = !on;
      (on ? confirm : withdraw).focus();
    };
    withdraw.addEventListener('click', () => asking(true));
    cancel.addEventListener('click', () => asking(false));
    confirm.addEventListener('click', () => void act(appId, 'Withdrawn', () => mark(appId, 'withdrawn', '')));
    buttons.append(withdraw, ' ', confirm, ' ', cancel);
  }
  if (buttons.childNodes.length) parts.push(buttons);
  if (!parts.length) parts.push(el('p', {}, 'No actions: this application is closed.'));
  return section('Actions', ...parts);
}

function gallery(detail: Detail): HTMLElement {
  const shots = screenshotItems(detail.application.appId, detail.screenshots);
  if (!shots.length) return section('Screenshots', el('p', {}, 'No screenshots yet.'));
  return section('Screenshots', el('ul', { class: 'gallery', role: 'list' }, ...shots.map(({ n, src, alt }) => {
    const open = el('button', { type: 'button', class: 'shot', 'aria-label': `Enlarge ${alt}` }, el('img', { src, alt, loading: 'lazy' }));
    open.addEventListener('click', () => {
      ui.viewerImage.src = src;
      ui.viewerImage.alt = alt;
      ui.viewerCaption.textContent = alt;
      ui.viewer.showModal();
    });
    return el('li', { role: 'listitem', 'data-n': String(n) }, el('figure', {}, open, el('figcaption', {}, alt)));
  })));
}

async function renderDetail(appId: string, mine = generation): Promise<void> {
  const detail = await api<Detail>(`/api/applications/${appId}`);
  if (mine !== generation) return;
  const { application, progress } = detail;
  const jobUrl = safeJobUrl(application.jobUrl);
  const questions = pendingItems(progress?.pendingQuestions ?? []);
  ui.detail.replaceChildren(
    el('p', {}, el('a', { href: '#/', id: 'back' }, '← Back to the board')),
    el('h2', { id: 'detail-heading', tabindex: '-1' }, `${application.company} — ${application.title ?? 'Untitled role'}`),
    el('p', { class: 'facts' }, `Status: ${statusLabel(application.status)} · ATS: ${application.ats}${application.role ? ` · Role: ${application.role}` : ''} · Updated ${formatWhen(application.updatedAt)} `, ...badges(application)),
    el('p', {}, jobUrl ? el('a', { href: jobUrl, id: 'job-link', target: '_blank', rel: 'noopener noreferrer' }, 'Open the job page') : 'No job page link.'),
    actions(detail),
    detail.profileChanged ? el('p', { class: 'flag' }, 'Profile changed since fill: re-fill before answering or resuming.') : el('span'),
    // R52: a job board posting the candidate applies to themselves: their answers, ready to copy.
    ...(hasAnswerPanel(application) ? [assistPanel(appId, {
      open: detail.open,
      onApplied: () => act(appId, 'Marked as applied', () => mark(appId, 'applied', '')),
      onChanged: () => act(appId, 'Job details saved', async () => undefined),
    })] : []),
    section('Pending questions', questions.length
      ? el('ul', { id: 'questions' }, ...questions.map(({ label, detail: about }) => el('li', {}, el('strong', {}, label), ` (${about})`)))
      : el('p', {}, 'No questions are pending.'),
    ...(detail.open && !detail.profileChanged && progress && !progress.finished && progress.pendingQuestions.length
      ? [questionsForm(appId, progress.pendingQuestions, () => act(appId, 'Resume started', () => resumeJob(appId)))]
      : [])),
    gallery(detail),
    section('Timeline', el('ol', { class: 'timeline', id: 'timeline' }, ...timelineItems(application.events).map((item) =>
      el('li', {}, el('time', { datetime: item.at }, item.when), ` · ${item.source} · ${item.status} · ${item.text}`)))),
  );
  byId('detail-heading').focus();
}

function render(): void {
  generation += 1;
  showError('');
  ui.actionStatus.textContent = '';
  const route: Route = parseRoute(location.hash);
  const other = OTHER_VIEWS.find((view) => location.hash === `#${view}`);
  for (const view of OTHER_VIEWS) ui[view].hidden = view !== other;
  for (const view of ['applications', ...OTHER_VIEWS]) {
    byId(`nav-${view}`).setAttribute('aria-current', (view === 'applications' ? !other : view === other) ? 'page' : 'false');
  }
  running.show(other === 'apply' || (!other && route.view !== 'detail'));
  if (other) {
    ui.controls.hidden = ui.summary.hidden = ui.board.hidden = ui.table.hidden = ui.detail.hidden = true;
    void { apply: applier, profile: editor, answers: bank }[other].load();
    return;
  }
  const listing = route.view !== 'detail';
  ui.controls.hidden = !listing;
  ui.summary.hidden = !listing;
  ui.board.hidden = route.view !== 'board';
  ui.table.hidden = route.view !== 'table';
  ui.detail.hidden = listing;
  ui.showBoard.setAttribute('aria-pressed', String(route.view === 'board'));
  ui.showTable.setAttribute('aria-pressed', String(route.view === 'table'));
  if (route.view === 'detail') {
    // Never leave a previous application (and its action buttons) on screen under another URL.
    ui.detail.replaceChildren();
    const mine = generation;
    renderDetail(route.appId).catch((error: Error) => { if (mine === generation) showError(error.message); });
    return;
  }
  renderListing(route.view);
}

function renderListing(view: 'board' | 'table'): void {
  const shown = filterApplications(applications, filters);
  ui.summary.textContent = summaryText(shown.length, applications.length);
  if (view === 'board') renderBoard(shown);
  else renderTable(shown);
}

async function loadApplications(): Promise<void> {
  applications = (await api<{ applications: Summary[] }>('/api/applications')).applications;
  renderFilters();
  // The user may have gone back to a listing while this was in flight: redraw it with the fresh data.
  const route = parseRoute(location.hash);
  if (route.view !== 'detail') renderListing(route.view);
}

/** After an Apply-page run: a job board posting opens its answer panel (R52); anything else shows on the board. */
async function afterApply(job: { appId: string | null } | null): Promise<void> {
  await loadApplications();
  const made = job?.appId ? applications.find((application) => application.appId === job.appId) : undefined;
  if (made && hasAnswerPanel(made)) location.hash = routeHref({ view: 'detail', appId: made.appId });
}

async function start(): Promise<void> {
  let loaded: { applications: Summary[] };
  [session, loaded] = await Promise.all([api<Session>('/api/session'), api<{ applications: Summary[] }>('/api/applications')]);
  await loadSession(); // the editor and the question forms send their writes through the shared helper
  editor = profileEditor(ui.profile, { onDummy: (dummy: boolean) => { dummyProfile = dummy; showBanner(); }, onSaved: () => void loadApplications() });
  bank = answersBank(ui.answers, { onOpen: (appId: string) => { location.hash = routeHref({ view: 'detail', appId }); } });
  // A run started from the Apply page is followed like any job; the board then shows the new application.
  applier = applyPage(ui.apply, {
    liveAnswers: session.liveAnswers === true,
    onStarted: (job: Job) => { runMode = job.mode ?? null; showBanner(); void follow(job).then(afterApply); },
  });
  running = runningPanel(ui.running);
  dummyProfile = session.dummy === true;
  showBanner();
  void follow(); // a job started before this page was opened
  applications = loaded.applications;
  renderFilters();
  ui.statusFilters.addEventListener('change', readFilters);
  ui.ats.addEventListener('change', readFilters);
  ui.role.addEventListener('change', readFilters);
  ui.text.addEventListener('input', readFilters);
  // Enter in the search box must not submit (and reload) the form.
  byId('filters').addEventListener('submit', (event) => event.preventDefault());
  // The skip link moves focus; changing the hash would be routed as "go to the board".
  byId('skip').addEventListener('click', (event) => { event.preventDefault(); byId('main').focus(); });
  ui.clear.addEventListener('click', () => {
    ui.text.value = '';
    filters = NO_FILTERS;
    renderFilters();
    render();
  });
  ui.showBoard.addEventListener('click', () => { location.hash = routeHref({ view: 'board' }); });
  ui.showTable.addEventListener('click', () => { location.hash = routeHref({ view: 'table' }); });
  ui.board.addEventListener('keydown', onBoardKey);
  ui.viewerClose.addEventListener('click', () => ui.viewer.close());
  window.addEventListener('hashchange', render);
  // First run (R55 onboarding): with no role yet, or a profile still missing sections, the Profile page comes first.
  // A failure here leaves the page as it is: the Profile page reports its own errors.
  let onboarding: { needsRole: boolean; complete: boolean } | undefined;
  try {
    onboarding = await api<{ needsRole: boolean; complete: boolean }>('/api/onboarding');
  } catch {
    onboarding = undefined;
  }
  if (onboarding && (onboarding.needsRole || !onboarding.complete) && (location.hash === '' || location.hash === '#/')) {
    location.hash = '#profile';
    return;
  }
  render();
}

start().catch((error: Error) => showError(error.message));
