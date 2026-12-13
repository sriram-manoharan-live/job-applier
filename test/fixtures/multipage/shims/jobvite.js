// The Jobvite form split into three steps (details, questions, voluntary), as multi-step Jobvite
// careersites show it; synthetic only. Continue checks the step's required fields first. The send
// button is a native submit, so a send that got through would be a POST the tests look for.
(() => {
  const steps = [...document.querySelectorAll('.jv-step')];
  const indicator = document.getElementById('jv-indicator');
  const back = document.getElementById('jv-back');
  const next = document.getElementById('jv-continue');
  const send = document.getElementById('jv-send');
  const clicks = [];
  window.__jv = { clicks };
  let at = 0;

  function show() {
    steps.forEach((step, index) => { step.hidden = index !== at; });
    indicator.textContent = `Step ${at + 1} of ${steps.length}`;
    back.hidden = at === 0;
    next.hidden = at === steps.length - 1;
    send.hidden = at !== steps.length - 1;
  }

  function missing() {
    const empty = [];
    for (const field of steps[at].querySelectorAll('.jv-form-field')) {
      if (field.hidden || !field.querySelector('.jv-required-label')) continue;
      field.querySelector('.jv-error')?.remove();
      const radios = [...field.querySelectorAll('input[type="radio"]')];
      const control = field.querySelector('input:not([type="radio"]), select, textarea');
      const filled = radios.length > 0 ? radios.some((radio) => radio.checked)
        : control.type === 'file' ? control.files.length > 0 : !!control.value;
      if (filled) continue;
      const error = document.createElement('span');
      error.className = 'jv-error';
      error.setAttribute('role', 'alert');
      error.textContent = 'This field is required';
      field.append(error);
      empty.push(field);
    }
    return empty;
  }

  next.addEventListener('click', () => {
    clicks.push('continue');
    if (missing().length > 0) return;
    at += 1;
    show();
  });
  back.addEventListener('click', () => {
    clicks.push('back');
    at -= 1;
    show();
  });
  send.addEventListener('click', () => clicks.push('send'));
  show();
})();
