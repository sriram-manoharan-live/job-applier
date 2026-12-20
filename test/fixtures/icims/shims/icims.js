// The iCIMS fixture's pages, all synthetic. Every page is a <form> posted natively by its own submit
// control, as on the real portal; this shim catches the submit event, keeps the values in sessionStorage
// and loads the next page with `?page=<name>` (values never go into the URL).
//
// Flags, from the first page's query (kept for the session):
//   ?page=<name>  start on that page: login (default), signin, create, profile, questions, eeo, signature, done
//   ?new=1        the email step leads straight to "create an account" (a new candidate)
//   ?verify=1     creating an account asks for the code emailed to the candidate
//   ?badpass=1    signing in fails with an error
//   ?validate=1   the profile page's first Next comes back with an error on Phone and Phone emptied
//                 (the portal re-checks it server-side); the second one passes
(() => {
  const store = {
    get: (key, fallback) => JSON.parse(window.sessionStorage.getItem(`icims.${key}`) ?? JSON.stringify(fallback)),
    set: (key, value) => window.sessionStorage.setItem(`icims.${key}`, JSON.stringify(value)),
  };
  const query = new URLSearchParams(window.location.search);
  const flags = { ...store.get('flags', {}) };
  for (const name of ['new', 'verify', 'badpass', 'validate']) if (query.get(name) === '1') flags[name] = true;
  store.set('flags', flags);
  const log = (entry) => store.set('log', [...store.get('log', []), entry]);
  const values = store.get('values', {});
  window.__fixture = { log: () => store.get('log', []), values: () => store.get('values', {}) };

  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element && event.target.closest('button, input[type=submit]');
    if (control?.id) log(`click:${control.id}`);
  }, true);

  const go = (page) => {
    const next = new URLSearchParams({ page });
    if (query.get('in_iframe')) next.set('in_iframe', '1');
    window.location.assign(`${window.location.pathname}?${next}`);
  };
  const field = (id, label, { type = 'text', required = false, extra = '' } = {}) => `
    <div class="iCIMS_FieldRow">
      <label for="${id}">${label}${required ? ' *' : ''}</label>
      <input id="${id}" name="${id}" type="${type}" class="iCIMS_Forms" ${required ? 'required' : ''} ${extra}>
    </div>`;
  const select = (id, label, options, required = false) => `
    <div class="iCIMS_FieldRow">
      <label for="${id}">${label}${required ? ' *' : ''}</label>
      <select id="${id}" name="${id}" ${required ? 'required' : ''}><option value="">(Choose one)</option>
        ${options.map((option) => `<option>${option}</option>`).join('')}</select>
    </div>`;
  const radios = (name, legend, options) => `
    <fieldset class="iCIMS_FieldRow"><legend>${legend} *</legend>
      ${options.map((option) => `<label><input type="radio" name="${name}" value="${option}" required> ${option}</label>`).join('')}
    </fieldset>`;
  const steps = ['profile', 'questions', 'eeo', 'signature'];
  const indicator = (page) => `<p class="iCIMS_StepIndicator" data-step-indicator>Step ${steps.indexOf(page) + 1} of ${steps.length}</p>`;
  const next = '<input type="submit" id="nextButton" class="iCIMS_NextButton iCIMS_PrimaryButton" value="Next">';

  const pages = {
    login: {
      wrapper: 'iCIMS_LoginPage',
      html: `
        <div id="iCIMS_Header" tabindex="-1"><h1 class="iCIMS_Header">Enter Your Information</h1></div>
        <form id="enterEmailForm" class="iCIMS_SignIn" method="post" action="login?step=email">
          <label for="email">Email</label>
          <input type="email" autocomplete="email" id="email" name="css_loginName" class="form-control" aria-describedby="iCIMS_ErrorMessage_login">
          <div id="gdpr_container">
            <div id="gdpr_legal_text"><p class="gdpr_candidateNotification"><strong>DATA PROTECTION STATEMENT</strong> (synthetic)</p></div>
            <div class="checkbox gdpr_wrapper no_space">
              <label for="accept_gdpr"><input type="checkbox" id="accept_gdpr" name="accept_gdpr" value="1" aria-required="true"> I Agree</label>
            </div>
          </div>
          <input id="enterEmailSubmitButton" type="submit" class="iCIMS_PrimaryButton gdprAnswerSubmitButton" value="Next">
        </form>`,
      submit(form) {
        if (!form.email.value.trim() || !form.accept_gdpr.checked) return error('Enter your email and agree to the privacy notice.');
        go(flags.new ? 'create' : 'signin');
      },
    },
    signin: {
      wrapper: 'iCIMS_LoginPage',
      html: `
        <div id="iCIMS_Header" tabindex="-1"><h1 class="iCIMS_Header">Log In</h1></div>
        <form id="loginForm" method="post" action="login?step=password">
          <label for="password">Password</label>
          <input type="password" id="password" name="password" autocomplete="current-password">
          <input id="loginSubmitButton" type="submit" class="iCIMS_PrimaryButton" value="Log In">
          <button type="button" id="createAccountLink">New here? Create an account</button>
        </form>
        ${createForm(true)}`,
      submit(form) {
        if (form.id === 'loginForm') {
          if (!form.password.value || flags.badpass) return error('The email or password is not correct.');
          return go('profile');
        }
        return create(form);
      },
    },
    create: {
      wrapper: 'iCIMS_LoginPage',
      html: `<div id="iCIMS_Header" tabindex="-1"><h1 class="iCIMS_Header">Create Your Account</h1></div>${createForm(false)}`,
      submit: (form) => create(form),
    },
    profile: {
      html: `
        <h1 class="iCIMS_Header">Candidate Profile</h1>${indicator('profile')}
        <form id="profileForm" method="post">
          ${field('firstName', 'First Name', { required: true })}
          ${field('lastName', 'Last Name', { required: true })}
          ${field('profileEmail', 'Email', { type: 'email', required: true })}
          ${field('phone', 'Phone', { type: 'tel', required: true, extra: 'aria-describedby="phoneError"' })}
          <p id="phoneError" class="iCIMS_ErrorMessage" role="alert" hidden></p>
          ${field('address1', 'Address Line 1')}
          ${field('city', 'City')}
          ${field('postal', 'Zip/Postal Code')}
          <div class="iCIMS_FieldRow"><label for="resume">Resume/CV</label> <input id="resume" name="resume" type="file"></div>
          ${next}
        </form>`,
      submit() {
        if (flags.validate && !store.get('validated', false)) {
          // The portal re-checks the number on its side and sends the page back once.
          store.set('validated', true);
          store.set('reject', 'phone');
          return go('profile');
        }
        go('questions');
      },
    },
    questions: {
      html: `
        <h1 class="iCIMS_Header">Job Questions</h1>${indicator('questions')}
        <form id="questionsForm" method="post">
          ${radios('authorized', 'Are you authorized to work in the United States?', ['Yes', 'No'])}
          ${field('salary', 'Desired Salary', { required: true })}
          ${select('source', 'How did you hear about this position?', ['Company website', 'Job board', 'Referral'])}
          ${next}
        </form>`,
      submit: () => go('eeo'),
    },
    eeo: {
      html: `
        <h1 class="iCIMS_Header">Voluntary Self-Identification</h1>${indicator('eeo')}
        <form id="eeoForm" method="post">
          <p>Providing this information is voluntary.</p>
          ${select('gender', 'Gender', ['Male', 'Female', 'Decline'])}
          ${select('veteran', 'Veteran status', ['Protected veteran', 'Not a protected veteran', 'Decline'])}
          ${next}
        </form>`,
      submit: () => go('signature'),
    },
    signature: {
      html: `
        <h1 class="iCIMS_Header">Electronic Signature</h1>${indicator('signature')}
        <form id="signatureForm" method="post">
          <p>By typing your full name below you sign this application electronically.</p>
          <div class="iCIMS_ESignature">
            ${field('esignature', 'Electronic Signature (type your full name)', { required: true })}
            <div class="iCIMS_FieldRow"><label for="esign_agree"><input type="checkbox" id="esign_agree" name="esign_agree" required> I certify that the information I gave is true *</label></div>
          </div>
          <input type="submit" id="iCIMS_SubmitApplication" class="iCIMS_PrimaryButton" value="Submit Application">
        </form>`,
      submit(form) {
        if (!form.esignature.value.trim() || !form.esign_agree.checked) return error('Sign the application to submit it.');
        log('submitted');
        void fetch('/icims/submitted', { method: 'POST', body: 'signature' }).catch(() => undefined);
        go('done');
      },
    },
    done: { html: '<h1 class="iCIMS_Header">Thank you for applying</h1><p>Your application was submitted.</p>' },
  };

  function createForm(hidden) {
    return `
      <form id="createAccountForm" method="post" action="login?step=create" ${hidden ? 'hidden' : ''}>
        <h2>New Candidate</h2>
        ${field('firstName', 'First Name')}
        ${field('lastName', 'Last Name')}
        ${field('newPassword', 'Create Password', { type: 'password', extra: 'autocomplete="new-password"' })}
        ${field('confirmPassword', 'Re-enter Password', { type: 'password', extra: 'autocomplete="new-password"' })}
        <input id="createAccountSubmitButton" type="submit" class="iCIMS_PrimaryButton" value="Create Account">
        <div id="codeStep" hidden>
          <p>We emailed you a code.</p>
          <label for="verificationCode">Verification Code</label>
          <input id="verificationCode" name="verificationCode" autocomplete="one-time-code">
          <input id="verifyCodeButton" type="submit" class="iCIMS_PrimaryButton" value="Verify">
        </div>
      </form>`;
  }

  function create(form) {
    const code = document.getElementById('codeStep');
    if (!code.hidden) {
      if (form.verificationCode.value.trim() === '000000' || !form.verificationCode.value.trim()) return error('That code is not right.');
      return go('profile');
    }
    const [password, again] = [form.newPassword.value, form.confirmPassword.value];
    if (!form.firstName.value || !form.lastName.value || !password || password !== again) return error('Fill in every account field.');
    log('account-created');
    if (flags.verify) {
      code.hidden = false;
      return undefined;
    }
    return go('profile');
  }

  function error(message) {
    const box = document.getElementById('iCIMS_ErrorMessage_login');
    box.textContent = message;
    box.classList.remove('NoDisplay');
  }

  const name = pages[query.get('page')] ? query.get('page') : 'login';
  const page = pages[name];
  document.getElementById('wrapper').classList.add(page.wrapper ?? 'iCIMS_CandidatePage');
  document.getElementById('slot').innerHTML = page.html;
  document.getElementById('createAccountLink')?.addEventListener('click', () => {
    document.getElementById('loginForm').hidden = true;
    document.getElementById('createAccountForm').hidden = false;
  });

  for (const form of document.querySelectorAll('form')) {
    for (const input of form.querySelectorAll('input:not([type=submit]):not([type=password]):not([type=file]), select')) {
      const key = `${name}.${input.name}`;
      if (input.type === 'radio') input.checked = values[key] === input.value;
      else if (input.type === 'checkbox') input.checked = values[key] === true;
      else if (values[key] !== undefined) input.value = values[key];
      input.addEventListener('change', () => {
        values[key] = input.type === 'checkbox' ? input.checked : input.value;
        store.set('values', values);
      });
      input.addEventListener('input', () => {
        values[key] = input.value;
        store.set('values', values);
      });
    }
    form.addEventListener('submit', (event) => {
      // The real portal also holds the post back (for its invisible captcha) before sending it.
      event.preventDefault();
      log(`submit:${form.id}`);
      page.submit?.(form);
    });
  }

  // A page sent back by the portal's own check: the field is emptied and marked.
  const rejected = store.get('reject', null);
  if (rejected && document.getElementById(rejected)) {
    store.set('reject', null);
    const input = document.getElementById(rejected);
    input.value = '';
    delete values[`${name}.${rejected}`];
    store.set('values', values);
    input.setAttribute('aria-invalid', 'true');
    const message = document.getElementById(`${rejected}Error`);
    message.textContent = 'Enter your phone number again.';
    message.hidden = false;
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      message.hidden = true;
    });
  }
})();
