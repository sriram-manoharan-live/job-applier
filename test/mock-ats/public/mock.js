// The mock ATS overlay (R32), added to every fixture page the mock serves. It turns each fixture's
// Submit (and Workday's and iCIMS's Create Account and Sign In) into real requests to the mock server, then asks
// for the verification code that was mailed, as an ATS would. Field values never leave the page:
// only the names of the fields are sent.
(() => {
  // Pages live under /job/<id>/<ats>/.
  const [, jobId, ats] = window.location.pathname.split('/').filter(Boolean);
  const submitControls = {
    greenhouse: '#application-form button[type=submit]',
    ashby: '.ashby-application-form-submit-button',
    jobvite: '#jv-application button[type=submit]',
    smartrecruiters: '[data-test="oneclick-submit"]',
    workday: '[data-automation-id="bottom-navigation-next-button"]',
    lever: 'form#application-form #btn-submit',
    icims: '#iCIMS_SubmitApplication',
    bamboohr: 'button[form="job-application-form"][type=submit]',
    teamtailor: '#job-application-form input[name=commit]',
    recruitee: '#offer-application-form button[type=submit]',
    rippling: 'form:has(input[type=file]) button[type=submit]',
  };

  const post = async (path, body) => {
    const response = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { ok: response.ok, body: await response.json().catch(() => ({})) };
  };

  const fieldNames = () => [...new Set([...document.querySelectorAll('input, select, textarea')]
    .map((element) => element.name || element.id).filter(Boolean))];

  const alert = (parent, text) => {
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.textContent = text;
    parent.append(message);
  };

  /** The page an ATS shows after Submit: the code from the email, then a confirmation. */
  async function submitFlow() {
    const started = await post('/__mock/flow', { ats, kind: 'submit', jobId, fields: fieldNames() });
    if (!started.ok) {
      alert(document.body, 'The application could not be sent. Try again.');
      return;
    }
    document.title = 'Verify your email';
    document.body.innerHTML = `
      <main id="mock-verification">
        <h1>Check your email</h1>
        <p>We sent a code to your email address. Enter it to finish your application.</p>
        <label for="mock-code">Verification code</label>
        <input id="mock-code" autocomplete="one-time-code">
        <button type="button" id="mock-verify">Verify</button>
      </main>`;
    const main = document.getElementById('mock-verification');
    document.getElementById('mock-verify').addEventListener('click', async () => {
      const code = document.getElementById('mock-code').value.trim();
      const verified = await post('/__mock/verify', { flow: started.body.flow, code });
      if (!verified.ok) {
        alert(main, 'That code is not right.');
        return;
      }
      document.title = 'Application submitted';
      document.body.innerHTML = '<main id="mock-confirmation"><h1>Application submitted</h1>' +
        '<p>Thank you for applying. This was the local mock ATS: nothing left this computer.</p></main>';
    });
  }

  // Capture runs before the fixture's own handlers, which only record the click.
  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element && event.target.closest(submitControls[ats]);
    if (!control) return;
    if (ats === 'workday' && !/\bsubmit\b/i.test(control.textContent)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void submitFlow();
  }, true);

  if (ats === 'icims') {
    // iCIMS's login: Log In is recorded and goes on; Create Account mails a code, and Verify checks it here
    // instead of in the fixture (which would take any code).
    let flow;
    document.addEventListener('click', async (event) => {
      const control = event.target instanceof Element && event.target.closest('input[type=submit], button');
      if (control?.id === 'loginSubmitButton') {
        await post('/__mock/sign-in', { ats });
        return;
      }
      if (control?.id !== 'createAccountSubmitButton' && control?.id !== 'verifyCodeButton') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const box = document.getElementById('iCIMS_ErrorMessage_login');
      const fail = (text) => {
        box.textContent = text;
        box.classList.remove('NoDisplay');
      };
      if (control.id === 'createAccountSubmitButton') {
        const started = await post('/__mock/flow', { ats, kind: 'create-account', jobId, fields: ['email', 'password'] });
        if (!started.ok) return fail('The account could not be created.');
        flow = started.body.flow;
        document.getElementById('codeStep').hidden = false;
        return;
      }
      const code = document.getElementById('verificationCode').value.trim();
      const verified = await post('/__mock/verify', { flow, code });
      if (!verified.ok) return fail('That code is not right.');
      window.location.assign(`/job/${encodeURIComponent(jobId)}/icims/apply.html?page=profile`);
    }, true);
    return;
  }

  // SmartRecruiters' SmartProfile wall: Create account mails a code and asks for it, as an account-based
  // portal would. The driver never gets here (a dry run stops at the wall); the mock exercises the flow itself.
  if (ats === 'smartrecruiters') {
    document.addEventListener('click', async (event) => {
      const control = event.target instanceof Element && event.target.closest('[data-test="create-account"]');
      if (!control) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const wall = document.querySelector('[data-test="smartprofile-sign-in"]');
      const started = await post('/__mock/flow', { ats, kind: 'create-account', jobId, fields: ['user', 'pass'] });
      if (!started.ok) {
        alert(wall, 'The account could not be created');
        return;
      }
      wall.insertAdjacentHTML('beforeend', `
        <div id="mock-account-code">
          <label for="sr-code">Verification code</label>
          <input id="sr-code" autocomplete="one-time-code">
          <button type="button" id="sr-verify">Verify</button>
        </div>`);
      document.getElementById('sr-verify').addEventListener('click', async () => {
        const code = document.getElementById('sr-code').value.trim();
        const verified = await post('/__mock/verify', { flow: started.body.flow, code });
        if (!verified.ok) {
          alert(wall, 'That code is not right.');
          return;
        }
        wall.innerHTML = '<h1 id="mock-account-created">Account created</h1>';
      });
    }, true);
  }

  if (ats !== 'workday') return;

  // Workday's account wall: the fixture's own handlers still run (they check the form and show the
  // "verify your email" notice); the mock also mails a code and asks for it.
  document.addEventListener('click', async (event) => {
    const control = event.target instanceof Element && event.target.closest('[data-automation-id]');
    const id = control?.getAttribute('data-automation-id');
    if (id === 'signInSubmitButton') {
      await post('/__mock/sign-in', { ats });
      return;
    }
    if (id !== 'createAccountSubmitButton') return;
    const started = await post('/__mock/flow', { ats, kind: 'create-account', jobId, fields: ['email', 'password'] });
    const slot = document.getElementById('slot');
    if (!started.ok) {
      alert(slot, 'Error: the account could not be created');
      return;
    }
    const step = document.createElement('div');
    step.innerHTML = `
      <label for="wd-code">Verification Code</label>
      <input id="wd-code" data-automation-id="verificationCode" autocomplete="one-time-code">
      <button type="button" data-automation-id="verifyCodeButton">Verify</button>`;
    slot.append(step);
    step.querySelector('button').addEventListener('click', async () => {
      const code = step.querySelector('input').value.trim();
      const verified = await post('/__mock/verify', { flow: started.body.flow, code });
      if (!verified.ok) {
        alert(slot, 'Error: the verification code is not right');
        return;
      }
      // Verified and signed in: the application starts.
      window.location.assign(`/job/${encodeURIComponent(jobId)}/workday/apply.html?step=my-information`);
    });
  }, true);
})();
