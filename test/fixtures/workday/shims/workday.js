// Workday-style widgets and a signed-in multi-step shell, all synthetic. The model changes only
// when the shims see events (see ../../generic/shims/model.js), and validation reads the model.
//   ?step=<name>      start on that step (else the draft's step)
//   ?nomarker=<name>  render that step without its marker
//   ?inject=<field>   clear the field on the first Next, so it errors once (a fixer can recover)
//   ?reject=<field>   report the field as invalid on every Next (a fixer cannot recover)
//   ?bounce=<name>    after the first valid Next on that step, render the same step again
//   ?serverreject=<field>  after the first valid Next, render the step again with an error on the field
//   ?step=start       the "Start Your Application" chooser: Apply Manually leads to the account step
//   ?step=account     the signed-out state: sign-in / create-account / guest apply, with no footer Next
//   ?create=1         show the create-account form first
//   ?guest=1          offer guest apply
//   ?password=<text>  the only password sign-in accepts (else any non-empty one)
//   ?verify=1         creating an account asks for an email verification instead of continuing
//   ?notice=1         signing in asks for an email verification instead of continuing
//   ?bare=1           the Sign In button has no automation id, only its name
//   ?conditional=1    Self Identify (CC-305) is shown only to candidates in the United States
//   ?expire=<name>    Next on that step finds the session over: the sign-in page comes back
// Like Workday, Next validates after a delay and leaves the last errors up until then.
(() => {
  const fixture = window.__fixture;
  const params = new window.URLSearchParams(window.location.search);
  const flow = [
    'account', 'my-information', 'my-experience', 'application-questions',
    'voluntary-disclosures', 'self-identify', 'review',
  ];
  const selector = (id) => `[data-automation-id="${id}"]`;
  const isEmpty = (value) => value === '' || value === false || value === undefined;
  const clearers = new Map(); // field name -> function that empties the control and the model

  function element(tag, id, attributes = {}) {
    const node = document.createElement(tag);
    node.setAttribute('data-automation-id', id);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  function option(label, onPick, ariaSuffix) {
    const item = document.createElement('li');
    item.setAttribute('role', 'option');
    item.textContent = label;
    // Some tenants give options an aria-label that is not their text.
    if (ariaSuffix) item.setAttribute('aria-label', `${label}${ariaSuffix}`);
    item.addEventListener('mousedown', (event) => event.preventDefault());
    item.addEventListener('click', () => onPick(label));
    return item;
  }

  const matching = (labels, query) =>
    labels.filter((label) => label.toLowerCase().includes(query.trim().toLowerCase()));

  // One prompt popup (search box + results, rendered after a delay) shared by every prompt field.
  const popup = element('div', 'promptPopup', { hidden: '' });
  const search = element('input', 'searchBox', { type: 'text', 'aria-label': 'Search', autocomplete: 'off' });
  const results = element('ul', 'promptOptions', { role: 'listbox', 'aria-label': 'Results' });
  popup.append(search, results);
  // One plain listbox shared by every dropdown field.
  const list = element('ul', 'dropdownList', { role: 'listbox', 'aria-label': 'Options', hidden: '' });
  let owner; // the trigger the open popup or list belongs to
  let pending;

  function closeAll() {
    clearTimeout(pending);
    popup.hidden = true;
    list.hidden = true;
    owner?.setAttribute('aria-expanded', 'false');
    owner = undefined;
  }
  document.addEventListener('mousedown', (event) => {
    if (owner && !popup.contains(event.target) && !list.contains(event.target) && event.target !== owner) {
      closeAll();
    }
  });

  const wires = {
    text(field, name) {
      const input = field.querySelector('input, textarea');
      fixture.register(name, input);
      for (const type of ['input', 'change']) input.addEventListener(type, () => fixture.set(name, input.value));
      clearers.set(name, () => {
        input.value = '';
        fixture.set(name, '');
      });
    },
    radio(field, name) {
      fixture.register(name, field);
      const radios = [...field.querySelectorAll('input[type="radio"]')];
      for (const radio of radios) radio.addEventListener('change', () => fixture.set(name, radio.value));
      clearers.set(name, () => {
        for (const radio of radios) radio.checked = false;
        fixture.set(name, '');
      });
    },
    checkbox(field, name) {
      const box = field.querySelector('input[type="checkbox"]');
      fixture.register(name, box, false);
      box.addEventListener('change', () => fixture.set(name, box.checked));
      clearers.set(name, () => {
        box.checked = false;
        fixture.set(name, false);
      });
    },
    checkboxes(field, name) {
      const boxes = [...field.querySelectorAll('input[type="checkbox"]')];
      fixture.register(name, field);
      for (const box of boxes) {
        box.addEventListener('change', () =>
          fixture.set(name, boxes.filter((one) => one.checked).map((one) => one.value).join(',')));
      }
      clearers.set(name, () => {
        for (const box of boxes) box.checked = false;
        fixture.set(name, '');
      });
    },
    date(field, name) {
      const month = field.querySelector(selector('dateSectionMonth-input'));
      const year = field.querySelector(selector('dateSectionYear-input'));
      const day = field.querySelector(selector('dateSectionDay-input')); // optional
      fixture.register(name, month);
      const update = () => {
        const valid = /^(0[1-9]|1[0-2])$/.test(month.value) && /^(19|20)\d\d$/.test(year.value) &&
          (!day || /^(0[1-9]|[12]\d|3[01])$/.test(day.value));
        fixture.set(name, valid ? [month.value, day?.value, year.value].filter(Boolean).join('/') : '');
      };
      for (const input of [month, year, day ?? month]) for (const type of ['input', 'change']) input.addEventListener(type, update);
      clearers.set(name, () => {
        month.value = '';
        year.value = '';
        if (day) day.value = '';
        fixture.set(name, '');
      });
    },
    prompt(field, name) {
      const trigger = field.querySelector(selector(name));
      const pill = field.querySelector(selector('selectedItem'));
      const labels = field.dataset.options ? field.dataset.options.split('|') : [];
      fixture.register(name, trigger);
      const listResults = () => {
        clearTimeout(pending);
        results.replaceChildren();
        pending = setTimeout(() => {
          results.replaceChildren(...matching(labels, search.value).map((label) => option(label, (picked) => {
            pill.textContent = picked;
            fixture.set(name, picked);
            closeAll();
          })));
        }, 100);
      };
      trigger.addEventListener('click', () => {
        closeAll();
        owner = trigger;
        document.body.append(popup);
        search.value = '';
        listResults();
        popup.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        search.focus();
      });
      search.addEventListener('input', () => {
        if (owner === trigger) listResults();
      });
      search.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && owner === trigger) closeAll();
      });
      clearers.set(name, () => {
        pill.textContent = '';
        fixture.set(name, '');
      });
    },
    dropdown(field, name) {
      const button = field.querySelector(selector(name));
      fixture.register(name, button);
      button.addEventListener('click', () => {
        const labels = field.dataset.options ? field.dataset.options.split('|') : [];
        const wasOpen = owner === button;
        closeAll();
        if (wasOpen) return;
        owner = button;
        document.body.append(list);
        list.replaceChildren(...labels.map((label) => option(label, (picked) => {
          // `?reject` style widget: a dropdown that never commits keeps its old text.
          if (params.get('stubborn') !== name) {
            button.textContent = picked;
            fixture.set(name, picked);
          }
          closeAll();
        }, field.dataset.ariaSuffix)));
        list.hidden = false;
        button.setAttribute('aria-expanded', 'true');
      });
      clearers.set(name, () => {
        button.textContent = 'Select One';
        fixture.set(name, '');
      });
    },
  };

  function wire(root) {
    for (const field of root.querySelectorAll('[data-widget]')) wires[field.dataset.widget](field, field.dataset.name);
  }

  window.__workday = { wire, validate: (root) => validate(root) };

  function validate(root) {
    for (const stale of root.querySelectorAll(`${selector('errorMessage')}, ${selector('errorBanner')}`)) stale.remove();
    const invalid = [];
    for (const field of root.querySelectorAll('[data-widget][data-required]')) {
      const name = field.dataset.name;
      const control = field.querySelector('input, button');
      if (isEmpty(fixture.model[name]) || params.get('reject') === name) {
        invalid.push(name);
        control.setAttribute('aria-invalid', 'true');
        const label = field.querySelector('label').textContent.replace(/\s*\*$/, '').trim();
        const message = element('div', 'errorMessage', { role: 'alert' });
        message.textContent = `Error: ${label} is required`;
        field.append(message);
      } else {
        control.removeAttribute('aria-invalid');
      }
    }
    return invalid;
  }

  const slot = document.getElementById('slot');
  const next = document.getElementById('next');
  if (!slot || !next) return; // the widgets page has no shell

  // Like Workday, the application is a draft: a visit without ?step= carries on where the last one stopped.
  let step = params.get('step') ?? window.localStorage.getItem('workday-draft') ?? 'my-information';
  let injected = !params.get('inject');
  let bounced = !params.get('bounce');
  let serverRejected = !params.get('serverreject');

  async function load(name) {
    step = name;
    window.localStorage.setItem('workday-draft', name);
    closeAll();
    slot.replaceChildren(); // like a real single-page app, the marker is gone while the next page loads
    next.textContent = name === 'review' ? 'Submit' : 'Save and Continue';
    const response = await fetch(`/workday/steps/${name}.html`);
    const html = await response.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    slot.innerHTML = html;
    if (params.get('nomarker') === name) slot.firstElementChild.removeAttribute('data-automation-id');
    wire(slot);
    next.hidden = name === 'account' || name === 'start';
    if (name === 'account') wireAccount();
    if (name === 'start') wireStart();
  }

  // The start page links record the click they receive; only Apply Manually goes on.
  function wireStart() {
    for (const id of ['autofillWithResume', 'useMyLastApplication']) {
      slot.querySelector(selector(id)).addEventListener('click', (event) => {
        event.preventDefault();
        fixture.clicks.push(id);
      });
    }
    slot.querySelector(selector('applyManually')).addEventListener('click', async (event) => {
      event.preventDefault();
      fixture.clicks.push('apply-manually');
      if (params.get('stuck')) return;
      await load(params.get('signedin') ? 'my-information' : 'account');
    });
  }

  // The account wall has buttons of its own instead of Next; each records the click it receives.
  function wireAccount() {
    const form = (kind) => slot.querySelector(`[data-account-form="${kind}"]`);
    const show = (kind) => {
      form('sign-in').hidden = kind !== 'sign-in';
      form('create').hidden = kind !== 'create';
    };
    const click = (id, action) => slot.querySelector(selector(id)).addEventListener('click', action);
    const verifyNotice = () => {
      const message = element('div', 'verifyEmailMessage');
      message.textContent = 'Check your email to verify your account.';
      slot.append(message);
      // ?code=<value>: the tenant verifies by a code typed here (?code=silent never answers).
      const code = params.get('code');
      if (!code) return;
      const label = document.createElement('label');
      label.htmlFor = 'verification-code';
      label.textContent = 'Verification Code';
      const input = element('input', 'verificationCode', { id: 'verification-code' });
      const button = element('button', 'verifyCodeButton', { type: 'button' });
      button.textContent = 'Verify';
      button.addEventListener('click', async () => {
        fixture.clicks.push('verify-code');
        if (code === 'silent') return;
        if (input.value !== code) {
          showError('Error: The verification code is not valid');
          return;
        }
        await load('my-information');
      });
      slot.append(label, input, button);
    };
    const showError = (text) => {
      slot.querySelector(selector('errorMessage'))?.remove();
      const message = element('div', 'errorMessage', { role: 'alert' });
      message.textContent = text;
      slot.append(message);
    };
    if (params.get('create')) show('create');
    if (params.get('guest')) slot.querySelector(selector('guestApplyButton')).hidden = false;
    click('createAccountLink', () => show('create'));
    click('signInLink', () => show('sign-in'));
    click('guestApplyButton', async () => {
      fixture.clicks.push('guest');
      await load('my-information');
    });
    click('signInSubmitButton', async () => {
      fixture.clicks.push('sign-in');
      if (params.get('flicker')) {
        // A re-render: the sign-in page goes away for a moment, then comes back with an error.
        const content = slot.querySelector(selector('signInContent'));
        content.hidden = true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        content.hidden = false;
        showError('Error: Something went wrong');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      const accepted = params.get('password') ?? fixture.model.signInPassword;
      if (!fixture.model.signInPassword || fixture.model.signInPassword !== accepted) {
        showError('Error: The email address or password is incorrect');
        return;
      }
      if (params.get('notice')) {
        verifyNotice();
        return;
      }
      await load('my-information');
    });
    click('createAccountSubmitButton', async () => {
      fixture.clicks.push('create-account');
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (!fixture.model.createPassword || fixture.model.createPassword !== fixture.model.createVerify) {
        showError('Error: The passwords do not match');
        return;
      }
      fixture.accountCreated = { password: fixture.model.createPassword };
      if (params.get('verify')) {
        verifyNotice();
        return;
      }
      await load('my-information');
    });
    if (params.get('bare')) slot.querySelector(selector('signInSubmitButton')).removeAttribute('data-automation-id');
  }

  next.addEventListener('click', async () => {
    if (step === 'review') {
      fixture.clicks.push('submit');
      return;
    }
    fixture.clicks.push('next');
    if (!injected) {
      injected = true;
      clearers.get(params.get('inject'))?.();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const invalid = validate(slot);
    if (invalid.length > 0) {
      const banner = element('div', 'errorBanner', { role: 'alert' });
      banner.textContent = `Errors found: ${invalid.length}`;
      slot.prepend(banner);
      return;
    }
    if (!serverRejected) {
      serverRejected = true;
      slot.replaceChildren();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await load(step);
      const message = element('div', 'errorMessage', { role: 'alert' });
      message.textContent = 'Error: the server rejected this value';
      slot.querySelector(`[data-name="${params.get('serverreject')}"]`).append(message);
      return;
    }
    if (!bounced && params.get('bounce') === step) {
      bounced = true;
      slot.replaceChildren(); // the step is gone long enough to be seen gone, then comes back
      await new Promise((resolve) => setTimeout(resolve, 500));
      await load(step);
      return;
    }
    if (params.get('expire') === step) {
      await load('account');
      return;
    }
    let following = flow[flow.indexOf(step) + 1];
    if (following === 'self-identify' && params.get('conditional') && fixture.model.country !== 'United States of America') {
      following = 'review';
    }
    await load(following);
  });

  void load(step);
})();
