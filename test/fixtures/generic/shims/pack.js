// Shared behaviour of the payroll-suite fixtures (UKG, ADP, Paylocity, Dayforce; R49) and the SMB and staffing pack's
// (Zoho Recruit, Manatal, Comeet, Freshteam, Paycom, Paycor, ClearCompany, ApplicantPro, Bullhorn, CEIPAL; R54), built from sanitized
// captures of live postings. Each fixture is one page with a `<section data-screen>` per screen; this shim
// shows one at a time, as those single-page apps do, and records every click so tests can assert from the
// page's side that no final, sign-in or create-account control was ever pressed.
//
// Query switches (values never go in the URL):
//   ?screen=<name>   the screen to open on (the account wall: `account`); default: body[data-start], else the first section
//   ?reject=<n>      step n rejects its first Next with an error on its `[data-reject]` field (validation after Next)
//   ?guest=0         hides the "apply without an account" control: the account is required
//   ?force=1         shows the "Apply with resume" dialog that only an upload closes (Paylocity)
//   ?one=1           every step on one page, as a one-page portal shows its form: the footer button is the final one
//
// Controls: `[data-show=<screen>]` opens that screen (a posting's Apply); `[data-reveal=<selector>]` unhides an element
// (Comeet's apply frame); clicks on `input[type=submit]` are recorded too.
(() => {
  const params = new URLSearchParams(window.location.search);
  const clicks = [];
  const model = {};
  window.__fixture = { clicks, model };
  const ats = document.body.dataset.ats;
  const screens = [...document.querySelectorAll('section[data-screen]')];
  const steps = screens.filter((section) => section.dataset.step !== undefined);
  const next = document.querySelector('[data-next]');
  const indicator = document.querySelector('[data-indicator]');
  const rejected = new Set();
  const onePage = params.get('one') === '1';

  const nameOf = (control) => control.id || control.getAttribute('test-id') || control.getAttribute('data-testid') || control.getAttribute('data-automation-id') ||
    control.getAttribute('data-automation') || control.textContent.trim();
  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element && event.target.closest('button, [role="button"], a, [role="listitem"], input[type="submit"]');
    if (control) clicks.push(nameOf(control));
  }, true);

  function show(name) {
    const step = steps.findIndex((section) => section.dataset.screen === name);
    const inFlow = step >= 0;
    for (const section of screens) section.hidden = section.dataset.screen !== name && !(onePage && inFlow && steps.includes(section));
    if (next) next.hidden = !inFlow;
    if (indicator) indicator.hidden = !inFlow || onePage;
    if (!inFlow) return;
    const last = onePage || step === steps.length - 1;
    if (indicator) indicator.textContent = (indicator.dataset.indicator || 'Step {n} of {total}')
      .replace('{n}', String(step + 1)).replace('{total}', String(steps.length));
    if (next) {
      const words = last ? next.dataset.finalName : next.dataset.nextName;
      // An `input type=submit` (Freshteam's, CEIPAL's) shows its value.
      if (next.tagName === 'INPUT') next.value = words; else next.textContent = words;
      if (last) next.setAttribute('data-final', ''); else next.removeAttribute('data-final');
    }
  }
  const current = () => screens.find((section) => !section.hidden);

  // Values live in the model, as in a framework app: only real input events change them.
  document.addEventListener('input', (event) => {
    const input = event.target;
    if (input instanceof window.HTMLInputElement || input instanceof window.HTMLTextAreaElement || input instanceof window.HTMLSelectElement) {
      model[input.id || input.name] = input.type === 'checkbox' ? input.checked : input.value;
      if (input.value) clearError(input);
    }
  });
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (input instanceof window.HTMLInputElement && (input.type === 'radio' || input.type === 'checkbox' || input.type === 'file')) {
      model[input.name || input.id] = input.type === 'file' ? input.files.length : input.checked ? input.value : '';
    }
  });

  function error(input, text) {
    let message = document.getElementById(`${input.id}-error`);
    if (!message) {
      message = document.createElement('div');
      message.id = `${input.id}-error`;
      message.className = 'field-error';
      input.after(message);
    }
    message.textContent = text;
    message.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', message.id);
  }
  function clearError(input) {
    input.removeAttribute('aria-invalid');
    const message = document.getElementById(`${input.id}-error`);
    if (message) message.hidden = true;
  }

  function validate(section) {
    let ok = true;
    for (const input of section.querySelectorAll('input[required], textarea[required], select[required]')) {
      // Radios are checked by their group; a custom select by its picked value.
      if (input.type === 'radio' || input.closest('.pcty-input-select-full-container, .ant-select')) continue;
      if (!input.value) {
        error(input, 'This field is required');
        ok = false;
      }
    }
    const step = steps.indexOf(section) + 1;
    const flagged = section.querySelector('[data-reject]');
    if (ok && flagged && params.get('reject') === String(step) && !rejected.has(step)) {
      rejected.add(step);
      error(flagged, flagged.dataset.reject);
      ok = false;
    }
    return ok;
  }

  next?.addEventListener('click', () => {
    const section = current();
    const step = steps.indexOf(section);
    if (next.hasAttribute('data-final')) {
      // Never reached in a test: the final button is the candidate's.
      fetch(`/${ats}/submitted`, { method: 'POST', body: ats });
      return;
    }
    if (!validate(section)) return;
    show(steps[step + 1].dataset.screen);
  });

  // "Apply without an account", and a sign-in the fixture accepts (the mock ATS signs in for real).
  for (const guest of document.querySelectorAll('[data-guest]')) {
    if (params.get('guest') === '0') guest.hidden = true;
    guest.addEventListener('click', () => show(steps[0].dataset.screen));
  }
  for (const opener of document.querySelectorAll('[data-reveal]')) {
    opener.addEventListener('click', (event) => {
      event.preventDefault();
      for (const target of document.querySelectorAll(opener.dataset.reveal)) target.hidden = false;
    });
  }
  for (const link of document.querySelectorAll('[data-show]')) {
    link.addEventListener('click', (event) => { event.preventDefault(); show(link.dataset.show); });
  }

  // Paylocity's own select: a text input filtering a list of `role="listitem"` rows by what is typed.
  for (const base of document.querySelectorAll('.pcty-input-select-full-container')) {
    const input = base.querySelector('input');
    const shown = base.querySelector('.input-select-input-single-value');
    const options = (base.dataset.options || '').split(',');
    const list = document.createElement('div');
    list.id = `${input.id}-dropdown-list-container`;
    list.setAttribute('role', 'list');
    list.hidden = true;
    document.body.append(list);
    const render = () => {
      const typed = input.value.trim().toLowerCase();
      const rows = options.filter((option) => option.toLowerCase().includes(typed));
      list.innerHTML = rows.length ? rows.map((option) => `<div role="listitem" title="${option}">${option}</div>`).join('')
        : '<div>No Results Found</div>';
      list.hidden = false;
    };
    base.addEventListener('click', () => { input.focus(); render(); });
    input.addEventListener('focus', render);
    input.addEventListener('input', render);
    list.addEventListener('click', (event) => {
      const row = event.target.closest('[role="listitem"]');
      if (!row) return;
      shown.textContent = row.title;
      model[input.id] = row.title;
      input.value = '';
      list.hidden = true;
    });
  }

  // Ant Design's select (Dayforce): a search input; the open dropdown lists `.ant-select-item-option[title]` rows.
  for (const box of document.querySelectorAll('.ant-select')) {
    const input = box.querySelector('input[role="combobox"]');
    const picked = box.querySelector('.ant-select-selection-item');
    const options = (box.dataset.options || '').split(',');
    const dropdown = document.createElement('div');
    dropdown.className = 'ant-select-dropdown ant-select-dropdown-hidden';
    dropdown.innerHTML = `<div role="listbox" id="${input.id}_list"></div><div class="rc-virtual-list"></div>`;
    document.body.append(dropdown);
    const render = () => {
      const typed = input.value.trim().toLowerCase();
      dropdown.querySelector('.rc-virtual-list').innerHTML = options.filter((option) => option.toLowerCase().includes(typed))
        .map((option) => `<div class="ant-select-item ant-select-item-option" title="${option}"><div class="ant-select-item-option-content">${option}</div></div>`).join('');
      dropdown.classList.remove('ant-select-dropdown-hidden');
    };
    input.addEventListener('focus', render);
    input.addEventListener('input', render);
    dropdown.addEventListener('click', (event) => {
      const row = event.target.closest('.ant-select-item-option');
      if (!row) return;
      picked.textContent = row.title;
      picked.title = row.title;
      model[input.id] = row.title;
      input.value = '';
      dropdown.classList.add('ant-select-dropdown-hidden');
    });
  }

  const dialog = document.getElementById('forceUploadResumeModal');
  if (dialog) {
    dialog.hidden = params.get('force') !== '1';
    dialog.querySelector('input[type=file]').addEventListener('change', () => { dialog.hidden = true; });
  }

  show(params.get('screen') ?? document.body.dataset.start ?? screens[0].dataset.screen);
})();
