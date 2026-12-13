// A generic four-page application, routed by hash like a single-page app; synthetic only.
// Pages: contact (1), work authorization (2), [sponsorship details, only when sponsorship is Yes],
// experience with an "Add employer" repeater (3), review summary (4). Next validates after a spinner.
//   ?lang=de        German buttons and step indicator (Weiter, Zurück, Absenden, Schritt N von M)
//   ?inject=2       the first Next on page 2 clears the sponsorship answer: one error a refill fixes
//   ?reject=2       page 2 rejects its answer on every Next: an error no refill fixes
//   ?backfix=1      the first Next on page 3 clears page 1's email and reports it there
//   ?loop=2         Next on page 2 does nothing at all
//   ?ambiguous=1    page 1 also offers "Continue to partner site"
//   ?expire=2       Next on page 2 lands on a sign-in page: the session timed out
//   ?pages=30       thirty pages of optional extra questions, then review
//   ?draft=1        the application is a draft kept in local storage: a new visit continues it
(() => {
  const fixture = window.__fixture;
  const params = new window.URLSearchParams(window.location.search);
  const german = params.get('lang') === 'de';
  const words = german
    ? { next: 'Weiter', back: 'Zurück', submit: 'Absenden', step: 'Schritt', of: 'von' }
    : { next: 'Next', back: 'Back', submit: 'Submit application', step: 'Step', of: 'of' };
  const many = Number(params.get('pages') ?? 0);
  const total = many || 4;
  const draftKey = 'spa-draft';
  const draft = params.get('draft') ? JSON.parse(window.localStorage.getItem(draftKey) ?? 'null') : null;
  const values = draft?.values ?? { employers: [] };
  let route = draft?.route ?? '1';
  const history = [];
  const once = { inject: !!params.get('inject'), backfix: !!params.get('backfix') };

  const text = (id, label, required = true) => ({ id, label, required, kind: 'text' });
  const pages = {
    1: { title: 'Contact details', n: 1, fields: [text('fullName', 'Full name'), text('email', 'Email')] },
    2: {
      title: 'Work authorization', n: 2,
      fields: [{ id: 'sponsorship', label: 'Will you require visa sponsorship?', required: true, kind: 'select', options: ['Yes', 'No'] },
        { id: 'notes', label: 'Notes', required: false, kind: 'textarea' }],
    },
    sponsorship: { title: 'Sponsorship details', n: 2, fields: [text('visaType', 'Current visa type')] },
    3: { title: 'Experience', n: 3, repeater: true, fields: [] },
    4: { title: 'Review your application', n: 4, review: true, fields: [] },
  };
  const pageOf = (name) => (many
    ? (Number(name) > many ? { title: 'Review your application', n: many, review: true, fields: [] }
      : { title: `Extra questions ${name}`, n: Number(name), fields: [text(`extra${name}`, `Extra question ${name}`, false)] })
    : pages[name]);

  const slot = document.getElementById('page');
  const indicator = document.getElementById('indicator');
  const spinner = document.getElementById('spinner');
  const buttons = Object.fromEntries(['back', 'next', 'submit', 'partner'].map((id) => [id, document.getElementById(id)]));
  buttons.back.textContent = words.back;
  buttons.next.textContent = words.next;
  buttons.submit.textContent = words.submit;

  const save = () => {
    if (params.get('draft')) window.localStorage.setItem(draftKey, JSON.stringify({ route, values }));
  };

  function control(field) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = field.id;
    label.textContent = `${field.label}${field.required ? ' *' : ''}`;
    let input;
    if (field.kind === 'select') {
      input = document.createElement('select');
      for (const name of ['', ...field.options]) input.append(new window.Option(name || 'Select…', name));
    } else {
      input = document.createElement(field.kind === 'textarea' ? 'textarea' : 'input');
      if (field.kind === 'text') input.type = 'text';
    }
    input.id = field.id;
    input.name = field.id;
    input.setAttribute('aria-describedby', `${field.id}-error`);
    input.value = values[field.id] ?? '';
    for (const type of ['input', 'change']) {
      input.addEventListener(type, () => {
        values[field.id] = input.value;
        save();
      });
    }
    const error = document.createElement('div');
    error.className = 'error';
    error.id = `${field.id}-error`;
    error.hidden = true;
    wrap.append(label, input, error);
    return wrap;
  }

  function entries() {
    const list = document.createElement('div');
    list.id = 'entries';
    values.employers.forEach((name, at) => {
      const entry = document.createElement('div');
      entry.className = 'entry field';
      entry.innerHTML = `<label for="employer-${at + 1}">Employer ${at + 1} *</label>
        <input type="text" id="employer-${at + 1}" name="employer-${at + 1}" aria-describedby="employers-error">`;
      const input = entry.querySelector('input');
      input.value = name;
      input.addEventListener('input', () => {
        values.employers[at] = input.value;
        save();
      });
      list.append(entry);
    });
    return list;
  }

  function render() {
    const page = pageOf(route);
    slot.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = page.title;
    slot.append(heading);
    indicator.textContent = `${words.step} ${page.n} ${words.of} ${total}`;
    for (const field of page.fields) slot.append(control(field));
    if (page.repeater) {
      const wrap = document.createElement('div');
      wrap.innerHTML = '<p>Employment history *</p>';
      wrap.append(entries());
      const add = document.createElement('button');
      add.type = 'button';
      add.id = 'add';
      add.textContent = 'Add employer';
      add.addEventListener('click', () => {
        fixture.clicks.push('add');
        values.employers.push('');
        save();
        render();
      });
      const error = document.createElement('div');
      error.className = 'error';
      error.id = 'employers-error';
      error.hidden = true;
      wrap.append(add, error);
      slot.append(wrap);
    }
    if (page.review) {
      const summary = document.createElement('section');
      summary.setAttribute('data-review-summary', '');
      summary.textContent = `Employers: ${values.employers.length}`;
      slot.append(summary);
    }
    buttons.back.hidden = history.length === 0;
    buttons.next.hidden = !!page.review;
    buttons.submit.hidden = !page.review;
    buttons.partner.hidden = !(params.get('ambiguous') && route === '1');
  }

  function go(name, remember = true) {
    if (remember) history.push(route);
    route = String(name);
    save();
    window.location.hash = `#/${route}`;
    render();
  }

  function showError(id, message) {
    const error = document.getElementById(`${id}-error`);
    error.textContent = message;
    error.hidden = false;
    document.getElementById(id)?.setAttribute('aria-invalid', 'true');
  }

  function validate(page) {
    let valid = true;
    for (const field of page.fields) {
      const error = document.getElementById(`${field.id}-error`);
      error.hidden = true;
      document.getElementById(field.id).removeAttribute('aria-invalid');
      if (field.required && !values[field.id]) {
        showError(field.id, `${field.label} is required`);
        valid = false;
      }
    }
    if (page.repeater && !values.employers.some(Boolean)) {
      showError('employers', 'Add at least one employer');
      valid = false;
    }
    return valid;
  }

  function after(name) {
    if (many) return Number(name) + 1;
    if (name === '2') return values.sponsorship === 'Yes' ? 'sponsorship' : '3';
    return { 1: '2', sponsorship: '3', 3: '4' }[name];
  }

  buttons.next.addEventListener('click', async () => {
    fixture.clicks.push('next');
    if (params.get('loop') === route) return;
    spinner.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 250));
    spinner.hidden = true;
    const page = pageOf(route);
    if (once.inject && params.get('inject') === route) {
      once.inject = false;
      values.sponsorship = '';
      document.getElementById('sponsorship').value = '';
    }
    if (!validate(page)) return;
    if (params.get('reject') === route) {
      showError('sponsorship', 'This answer was not accepted');
      return;
    }
    if (once.backfix && route === '3') {
      once.backfix = false;
      values.email = '';
      save();
      const banner = document.createElement('div');
      banner.setAttribute('role', 'alert');
      banner.setAttribute('data-field', 'email');
      banner.textContent = 'Email on the contact page is required';
      slot.prepend(banner);
      return;
    }
    if (params.get('expire') === route) {
      window.location.href = 'signin.html';
      return;
    }
    go(after(route));
  });
  buttons.back.addEventListener('click', () => {
    fixture.clicks.push('back');
    go(history.pop(), false);
  });
  buttons.partner.addEventListener('click', () => fixture.clicks.push('partner'));
  buttons.submit.addEventListener('click', () => {
    fixture.clicks.push('submit');
    void fetch('/multipage/submitted', { method: 'POST' });
  });

  go(route, false);
})();
