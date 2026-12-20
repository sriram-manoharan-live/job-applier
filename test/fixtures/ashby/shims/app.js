// Renders the Ashby application form client-side from window.__appData, in the DOM shape of a
// rendered capture, and simulates "autofill from resume". State lives in window.__fixture.model and
// changes only when events arrive, like framework state: writing `element.value` alone changes nothing.
//
// Query switches:  ?captcha=visible  a visible reCAPTCHA checkbox widget is on the page
//                  ?captcha=escalated  the idle challenge frame is on screen
//                  (default) Ashby's invisible reCAPTCHA: a badge, and an idle challenge frame off-screen
//  ?parse=late  one more overwrite lands once the LinkedIn field is edited
//                  ?parse=hang  the resume parse never finishes
//  window.__fixture.sweep()  a late parse result writes name, email and phone again, after the driver is done (SRI-124)
(() => {
  const params = new window.URLSearchParams(window.location.search);
  const data = window.__appData;
  const model = {};
  const fixture = { model, submitted: false, parseApplied: false, clicks: [] };
  window.__fixture = fixture;

  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const set = (path, value) => { model[path] = value; };
  fixture.sweep = () => {
    for (const key of ['_systemfield_name', '_systemfield_email', 'phone']) overwrite(key, parsed[key]);
  };

  // What the resume parser writes: values that differ from the candidate's profile.
  const parsed = {
    _systemfield_name: 'Parsed Person',
    _systemfield_email: 'parsed@example.invalid',
    phone: '+1 555-0100',
    linkedin: 'https://example.invalid/in/parsed',
  };
  const parsedLocation = 'Parsed City, Parsedland';
  const inputs = {};
  let locationValue;
  let parseDone = false;
  let lateDone = false; // the late write happens once

  const overwrite = (path, value) => {
    inputs[path].value = value;
    set(path, value);
  };

  const title = (field, tag, forId) => {
    // The live page's class is a CSS-module name (`_required_<hash>`): `window.__requiredClass` gives one.
    const attrs = { class: `ashby-application-form-question-title${field.required ? ` ${window.__requiredClass ?? '_required'}` : ''}` };
    if (forId) attrs.for = forId;
    return el(tag, attrs, field.title);
  };

  const text = (field) => {
    const type = { Email: 'email', Phone: 'tel' }[field.type] ?? 'text';
    const input = el('input', { id: field.path, name: field.path, type });
    inputs[field.path] = input;
    set(field.path, '');
    for (const event of ['input', 'change']) input.addEventListener(event, () => set(field.path, input.value));
    if (field.path === 'linkedin') {
      input.addEventListener('input', () => {
        if (params.get('parse') === 'late' && parseDone && !lateDone) {
          lateDone = true;
          setTimeout(() => overwrite('_systemfield_email', 'late@example.invalid'), 50);
        }
      });
    }
    return [title(field, 'label', field.path), input];
  };

  const longText = (field) => {
    const input = el('textarea', { id: field.path, name: field.path });
    set(field.path, '');
    for (const event of ['input', 'change']) input.addEventListener(event, () => set(field.path, input.value));
    return [title(field, 'label', field.path), input];
  };

  const file = (field) => {
    const input = el('input', { id: field.path, name: field.path, type: 'file', hidden: '' });
    // Like the live page: the accepted file shows in a row with a delete button, under no known class.
    const name = el('div', { class: 'resume-row' });
    const button = el('button', { type: 'button' }, 'Upload File');
    button.addEventListener('click', () => input.click());
    set(field.path, '');
    input.addEventListener('change', () => {
      const chosen = input.files[0];
      name.textContent = chosen ? chosen.name : '';
      set(field.path, chosen ? chosen.name : '');
      if (!chosen) return;
      const status = el('div', { 'data-testid': 'resume-autofill-status', 'aria-busy': 'true' }, 'Parsing your resume…');
      // `delayed`: the marker goes up only once the upload "returns", not with the file change.
      const delay = params.get('parse') === 'delayed' ? 300 : 0;
      setTimeout(() => {
        document.querySelector('.ashby-application-form-container').prepend(status);
        if (params.get('parse') === 'hang') return;
        setTimeout(() => {
          for (const [path, value] of Object.entries(parsed)) overwrite(path, value);
          locationValue.textContent = parsedLocation;
          set('_systemfield_location', parsedLocation);
          fixture.parseApplied = true;
          parseDone = true;
          status.remove();
          // `timer`: one more write on a clock, landing while the driver is filling.
          if (params.get('parse') === 'timer') setTimeout(() => overwrite('_systemfield_email', 'timer@example.invalid'), 300);
        }, 600);
      }, delay);
    });
    return [title(field, 'div'), el('div', {}, button, input, name)];
  };

  // Suggestions arrive after a short delay and only for a non-empty search; the choice shows in
  // `.ashby-application-form-location-value`, and the input is cleared, as in a react-select.
  const places = ['Springfield, Exampleland', 'Shelbyville, Exampleland', 'Ogdenville, Exampleland'];
  const location_ = (field) => {
    const input = el('input', {
      id: field.path, role: 'combobox', 'aria-expanded': 'false', 'aria-controls': `${field.path}-list`, autocomplete: 'off',
    });
    const list = el('ul', { id: `${field.path}-list`, role: 'listbox', hidden: '' });
    locationValue = el('span', { class: 'ashby-application-form-location-value' });
    set(field.path, '');
    let pending;
    input.addEventListener('input', () => {
      clearTimeout(pending);
      pending = setTimeout(() => {
        const query = input.value.trim().toLowerCase();
        const hits = query ? places.filter((place) => place.toLowerCase().includes(query)) : [];
        list.replaceChildren(...hits.map((place) => {
          const option = el('li', { role: 'option' }, place);
          option.addEventListener('mousedown', (event) => event.preventDefault());
          option.addEventListener('click', () => {
            locationValue.textContent = place;
            set(field.path, place);
            input.value = '';
            list.hidden = true;
          });
          return option;
        }));
        list.hidden = hits.length === 0;
      }, 100);
    });
    input.addEventListener('blur', () => { list.hidden = true; });
    return [title(field, 'label', field.path), el('div', {}, locationValue, input, list)];
  };

  const yesNo = (field) => {
    set(field.path, '');
    const buttons = ['Yes', 'No'].map((answer) => {
      const button = el('button', { type: 'button', 'aria-pressed': 'false' }, answer);
      button.addEventListener('click', () => {
        for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
        set(field.path, answer);
      });
      return button;
    });
    return [title(field, 'div'), el('div', { class: 'ashby-application-form-boolean' }, ...buttons)];
  };

  const radios = (field) => {
    set(field.path, '');
    const options = field.options.map((option) => {
      const input = el('input', { type: 'radio', name: field.path, value: option });
      input.addEventListener('change', () => set(field.path, option));
      return el('label', {}, input, ` ${option}`);
    });
    return [title(field, 'div'), el('div', {}, ...options)];
  };

  const checkboxes = (field) => {
    set(field.path, []);
    const options = field.options.map((option) => {
      const input = el('input', { type: 'checkbox', value: option });
      input.addEventListener('change', () => {
        const rest = model[field.path].filter((chosen) => chosen !== option);
        set(field.path, input.checked ? [...rest, option] : rest);
      });
      return el('label', {}, input, ` ${option}`);
    });
    return [title(field, 'div'), el('div', {}, ...options)];
  };

  const dropdown = (field) => {
    const select = el('select', { id: field.path, name: field.path },
      el('option', { value: '' }, 'Select…'),
      ...field.options.map((option) => el('option', { value: option }, option)));
    set(field.path, '');
    select.addEventListener('change', () => set(field.path, select.value));
    return [title(field, 'label', field.path), select];
  };

  const renderers = {
    String: text, Email: text, Phone: text, LongText: longText, File: file, Location: location_,
    Boolean: yesNo, ValueSelect: radios, MultiValueSelect: checkboxes, ValueSelectDropdown: dropdown,
  };

  const entry = (field) => el('div', { class: 'ashby-application-form-field-entry' }, ...renderers[field.type](field));

  // reCAPTCHA as Google embeds it. The frames load about:blank so nothing leaves the fixture server.
  const frame = (query, style) => el('iframe', {
    title: 'reCAPTCHA', src: `about:blank#/recaptcha/api2/${query}`, style,
  });
  const recaptcha = () => {
    const mode = params.get('captcha');
    if (mode === 'visible') {
      return [el('div', { class: 'g-recaptcha' }, frame('anchor?ar=1&size=normal', 'width:304px;height:78px'))];
    }
    return [
      el('div', { class: 'grecaptcha-badge', style: 'position:fixed;bottom:14px;right:0;width:256px;height:60px' },
        frame('anchor?ar=1&size=invisible', 'width:256px;height:60px')),
      el('div', { style: mode === 'escalated' ? '' : 'position:absolute;top:-10000px;visibility:hidden' },
        frame('bframe?hl=en', 'width:400px;height:580px')),
    ];
  };

  // The page's own JS needs a moment, as the real one does.
  setTimeout(() => {
    const fields = [...data.form.fields];
    fields.push(...(window.__extraFields ?? []));
    const submit = el('button', { type: 'button', class: 'ashby-application-form-submit-button' }, 'Submit Application');
    submit.addEventListener('click', () => {
      fixture.submitted = true;
      fixture.clicks.push('submit');
      fetch('/ashby/submit', { method: 'POST' }).catch(() => undefined);
    });
    document.getElementById('root').append(el('div', { class: 'ashby-application-form-container' },
      el('h1', {}, data.posting.title),
      ...fields.map(entry),
      el('h2', {}, 'U.S. Equal Employment Opportunity Information'),
      ...data.form.eeo.map(entry),
      ...recaptcha(),
      submit));
  }, 300);
})();
