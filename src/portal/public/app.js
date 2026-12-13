// The portal page. It only talks to its own origin. Three views, switched by the address's hash:
// applications (with pending questions and resume), the profile editor, and the answers bank.
import { answersBank } from './answers.js';
import { el, loadSession } from './api.js';
import { applicationsView } from './applications.js';
import { profileEditor } from './profile.js';

const mode = document.getElementById('mode');
const banner = document.getElementById('dry-run');
const VIEWS = ['applications', 'profile', 'answers'];

let sessionDryRun = false;
let dummyProfile = false;
function showBanner() {
  banner.hidden = !(sessionDryRun || dummyProfile);
  banner.textContent = dummyProfile
    ? 'DRY-RUN: the dummy profile is loaded; nothing will be submitted.'
    : 'DRY-RUN: nothing will be submitted.';
}

const applications = applicationsView(document.getElementById('view-applications'));
const profile = profileEditor(document.getElementById('view-profile'), {
  onDummy: (dummy) => { dummyProfile = dummy; showBanner(); },
  onSaved: () => { void applications.load(); },
});
const answers = answersBank(document.getElementById('view-answers'), {
  onOpen: (appId) => {
    window.location.hash = '#applications';
    void applications.open(appId);
  },
});

function route() {
  const current = VIEWS.find((view) => window.location.hash === `#${view}`) ?? 'applications';
  for (const view of VIEWS) {
    document.getElementById(`view-${view}`).hidden = view !== current;
    document.querySelector(`a[href="#${view}"]`).setAttribute('aria-current', view === current ? 'page' : 'false');
  }
  if (current === 'answers') void answers.load();
}

async function start() {
  const session = await loadSession();
  sessionDryRun = session.dryRun;
  mode.textContent = session.dryRun ? '' : `Mode: ${session.mode}`;
  showBanner();
  window.addEventListener('hashchange', route);
  route();
  // Shows any job started before this page was opened, then the applications.
  await Promise.all([applications.follow(), profile.load()]);
}

start().catch((error) => {
  document.getElementById('view-applications').replaceChildren(el('p', { class: 'error', text: error.message }));
});
