// The multi-step oneclick form: personal information, screening questions, privacy consent, then a
// review page with Submit. Values live in `model`, never in the URL.
//   ?inject=2   the first Next on the screening page clears its answer: an error one refill fixes
(() => {
  const params = new window.URLSearchParams(window.location.search);
  const model = {};
  let route = 1;
  let injected = false;
  const pages = [
    ['Personal information', `
      <div class="field"><label for="first">First name *</label> <input id="first" name="first" type="text"></div>
      <div class="field"><label for="last">Last name *</label> <input id="last" name="last" type="text"></div>
      <div class="field"><label for="mail">Email *</label> <input id="mail" name="mail" type="email"></div>
      <div class="field"><label for="tel">Phone number</label> <input id="tel" name="tel" type="tel"></div>
      <div class="field"><label for="resume">Resume</label> <input id="resume" name="resume" type="file"></div>`],
    ['Screening questions', `
      <fieldset class="field">
        <legend>Are you authorized to work in the United States? *</legend>
        <label><input type="radio" name="auth" value="y"> Yes</label>
        <label><input type="radio" name="auth" value="n"> No</label>
      </fieldset>
      <div class="error" id="auth-error" hidden></div>`],
    ['Privacy', `
      <div class="field">
        <label><input type="checkbox" id="privacy" name="privacy"> I consent to the processing of my personal data as described in the Privacy Policy *</label>
      </div>
      <div class="error" id="privacy-error" hidden></div>`],
    ['Review', '<div data-test="oneclick-review">Please check your answers, then submit.</div>'],
  ];
  const required = { 1: ['first', 'last', 'mail'], 2: ['auth'], 3: ['privacy'] };
  const page = document.getElementById('page');
  const next = document.getElementById('next');
  const back = document.getElementById('back');
  const submit = document.getElementById('submit');

  function render() {
    const [title, html] = pages[route - 1];
    document.getElementById('indicator').textContent = `Step ${route} of ${pages.length}`;
    page.innerHTML = `<h2>${title}</h2>${html}`;
    for (const input of page.querySelectorAll('input')) {
      if (input.type === 'file') continue;
      if (input.type === 'radio') {
        input.checked = model[input.name] === input.value;
        input.addEventListener('change', () => { model[input.name] = input.value; });
      } else if (input.type === 'checkbox') {
        input.checked = model[input.name] === true;
        input.addEventListener('change', () => { model[input.name] = input.checked; });
      } else {
        input.value = model[input.name] ?? '';
        input.addEventListener('input', () => { model[input.name] = input.value; });
      }
    }
    back.hidden = route === 1;
    next.hidden = route === pages.length;
    submit.hidden = route !== pages.length;
  }

  function fail(name) {
    const error = document.getElementById(`${name}-error`);
    error.textContent = 'This question is required';
    error.hidden = false;
    error.setAttribute('role', 'alert');
    document.getElementById(name)?.setAttribute('aria-invalid', 'true');
  }

  next.addEventListener('click', () => {
    if (!injected && params.get('inject') === String(route) && route === 2) {
      injected = true;
      model.auth = '';
      for (const input of page.querySelectorAll('input[type=radio]')) input.checked = false;
      fail('auth');
      return;
    }
    const missing = (required[route] ?? []).filter((name) => !model[name]);
    if (missing.length > 0) {
      for (const name of missing) fail(name);
      return;
    }
    route += 1;
    render();
  });
  back.addEventListener('click', () => { route -= 1; render(); });
  render();
})();
