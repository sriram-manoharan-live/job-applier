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
    // The payroll suites (R49): one footer button that reads Submit Application on the last step.
    workable: '[data-ui="apply-button"]',
    ukg: '[data-next]',
    adp: '[data-next]',
    paylocity: '[data-automation-id="btnNext"]',
    dayforce: '[data-next]',
    lever: 'form#application-form #btn-submit',
    icims: '#iCIMS_SubmitApplication',
    // SuccessFactors (R49): the application's footer button reads Apply on the last step.
    successfactors: '[data-next]',
    bamboohr: 'button[form="job-application-form"][type=submit]',
    teamtailor: '#job-application-form input[name=commit]',
    recruitee: '#offer-application-form button[type=submit]',
    rippling: 'form:has(input[type=file]) button[type=submit]',
  };
  // The SMB and staffing pack (R54): the shared shim's footer button, which sends only once it is the final one.
  const pack = ['zohorecruit', 'manatal', 'comeet', 'freshteam', 'paycom', 'paycor', 'clearcompany', 'applicantpro', 'bullhorn', 'ceipal'];
  for (const name of pack) submitControls[name] = '[data-next][data-final]';
  /** Footer buttons that only send on the last step, by their words. */
  const sendsByName = ['workday', 'ukg', 'adp', 'paylocity', 'dayforce', 'successfactors'];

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
    if (sendsByName.includes(ats) && !/\bsubmit\b|^\s*apply\s*$/i.test(control.textContent)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void submitFlow();
  }, true);

  // The payroll suites' account steps (R49): Create Account (or ADP's Continue) mails a code, asked for in the
  // account form itself; Verify makes the account and the application starts. Sign In is recorded.
  const accounts = {
    workable: {
      create: '[data-ui="create-account"]',
      code: '<input id="verification-code" autocomplete="one-time-code"><button type="button" id="verify-code">Verify</button>',
      verify: '#verify-code', after: '?ask=1',
    },
    ukg: {
      create: '#sign-up', signIn: '#sign-in',
      code: '<form data-form-primary="true" onsubmit="return false"><label for="code">Verification code</label>' +
        '<input id="code" autocomplete="one-time-code"><button type="button" name="action">Continue</button></form>',
      verify: 'button', after: '',
    },
    adp: {
      create: '#recruitment_login_recaptcha',
      code: '<div data-view-name="verificationCodeView"><label for="adp-code">Verification code</label>' +
        '<input id="adp-code" autocomplete="one-time-code"><button type="button" aria-label="Verify">Verify</button></div>',
      verify: 'button', after: '?screen=personal',
    },
    // R54: Paycom's Continue To Application and ApplicantPro's Continue (email) mail a code; the card's one call to
    // action becomes Verify, so ApplicantPro's Continue gives way to it.
    paycom: {
      create: '[data-testid="createAccountNextButton-loadingbutton"]',
      code: '<div><label for="pc-code">Verification code</label><input id="pc-code" autocomplete="one-time-code">' +
        '<button type="button" data-testid="verifyCode-loadingbutton">Verify</button></div>',
      verify: 'button', after: '?screen=contact',
    },
    applicantpro: {
      create: '#auth-continue', hideCreate: true,
      code: '<label for="ap-code">Enter the code we sent you</label><input id="ap-code" autocomplete="one-time-code">' +
        '<div class="inline-auth-card__cta-slot"><button type="button" class="w-button primary--bg" id="ap-verify">Verify</button></div>',
      verify: '#ap-verify', after: '?screen=contact',
    },
    dayforce: {
      create: '[test-id="candidate-create-account-submit"]', signIn: '[test-id="candidate-sign-in-submit"]',
      code: '<div test-id="verification-code-input"><label for="df-code">Verification code</label>' +
        '<input id="df-code" autocomplete="one-time-code"></div><button type="button" test-id="verification-code-submit">Verify</button>',
      verify: '[test-id="verification-code-submit"]', after: '?screen=candidate-info',
    },
    // SuccessFactors' Sign In and Create Account post the page's form natively: the mock keeps the page.
    successfactors: {
      create: '#fbclc_createAccountButton', signIn: '.extLoginFormContent .button_row button',
      code: '<div id="otpContainer"><label for="sf-otp">Verification code</label>' +
        '<input id="sf-otp" autocomplete="one-time-code"><button type="button">Verify</button></div>',
      verify: 'button', after: '?screen=application',
    },
  };
  const account = accounts[ats];
  if (account) {
    document.addEventListener('click', async (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (account.signIn && target?.closest(account.signIn)) {
        await post('/__mock/sign-in', { ats });
        return;
      }
      const create = target?.closest(account.create);
      if (!create) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const started = await post('/__mock/flow', { ats, kind: 'create-account', jobId, fields: ['email'] });
      const form = create.closest('section') ?? document.body;
      if (!started.ok) {
        alert(form, 'Error: the account could not be created');
        return;
      }
      const step = document.createElement('div');
      step.innerHTML = account.code;
      form.append(step);
      if (account.hideCreate) create.hidden = true;
      step.querySelector(account.verify).addEventListener('click', async () => {
        const code = step.querySelector('input').value.trim();
        const verified = await post('/__mock/verify', { flow: started.body.flow, code });
        if (!verified.ok) {
          alert(form, 'Error: the verification code is not right');
          return;
        }
        window.location.assign(`${window.location.pathname}${account.after}`);
      });
    }, true);
    return;
  }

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
