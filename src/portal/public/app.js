// The portal page. It only talks to its own origin; the board UI builds on this (SRI-72).
const summary = document.getElementById('summary');
const list = document.getElementById('applications');
const mode = document.getElementById('mode');

async function getJson(path) {
  const response = await fetch(path, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

async function load() {
  const session = await getJson('/api/session');
  mode.textContent = session.dryRun ? 'DRY RUN: nothing will be submitted' : `Mode: ${session.mode}`;
  const { applications } = await getJson('/api/applications');
  summary.textContent = `${applications.length} tracked application${applications.length === 1 ? '' : 's'}`;
  for (const entry of applications) {
    const item = document.createElement('li');
    item.textContent = `${entry.company} · ${entry.title ?? 'untitled'} · ${entry.status}`;
    list.append(item);
  }
}

load().catch((error) => {
  summary.textContent = error.message;
});
