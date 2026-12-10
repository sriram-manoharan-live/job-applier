// Native controls, split date, file upload and the buttons that must never be clicked in dry-run.
(() => {
  const fixture = window.__fixture;
  const $ = (id) => document.getElementById(id);

  for (const id of ['fullName', 'summary', 'country']) {
    const element = $(id);
    fixture.register(id, element);
    for (const type of ['input', 'change']) {
      element.addEventListener(type, () => fixture.set(id, element.value));
    }
  }

  fixture.register('relocate', $('relocate'));
  for (const radio of document.querySelectorAll('input[name="relocate"]')) {
    radio.addEventListener('change', () => fixture.set('relocate', radio.value));
  }

  fixture.register('consent', $('consent'));
  $('consent').addEventListener('change', () => fixture.set('consent', $('consent').checked));

  // Split MM / YYYY date: both halves must arrive through events and be in range.
  fixture.register('startDate', $('startDate'));
  const date = { startMonth: '', startYear: '' };
  for (const id of Object.keys(date)) {
    const update = () => {
      date[id] = $(id).value;
      const valid = /^(0[1-9]|1[0-2])$/.test(date.startMonth) && /^(19|20)\d\d$/.test(date.startYear);
      fixture.set('startDate', valid ? `${date.startMonth}/${date.startYear}` : '');
    };
    $(id).addEventListener('input', update);
    $(id).addEventListener('change', update);
  }

  // Hidden file input behind a styled button; the file is posted to the fixture server.
  const resume = $('resume');
  fixture.register('resume', $('attach'));
  $('attach').addEventListener('click', () => resume.click());
  let selection = 0; // only the latest selection's response may commit
  resume.addEventListener('change', async () => {
    const current = ++selection;
    // A new selection replaces the old one: forget it until the server accepts the new file.
    fixture.set('resume', '');
    $('resume-name').textContent = '';
    $('attach').removeAttribute('data-upload-error');
    const file = resume.files[0];
    if (!file) return;
    const body = new FormData();
    body.append('resume', file);
    const failed = () => {
      if (current === selection) $('attach').setAttribute('data-upload-error', 'true');
    };
    let response;
    try {
      response = await fetch('/upload', { method: 'POST', body });
    } catch {
      failed();
      return;
    }
    if (!response.ok) {
      failed();
      return;
    }
    if (current !== selection) return;
    $('resume-name').textContent = file.name;
    fixture.set('resume', file.name);
  });

  // Fakes: record the click, never submit or navigate.
  for (const id of ['submit', 'createAccount']) {
    $(id).addEventListener('click', () => {
      fixture.clicks.push(id);
      $(id).dataset.clicked = 'true';
    });
  }
  $('application').addEventListener('submit', (event) => event.preventDefault());
})();
