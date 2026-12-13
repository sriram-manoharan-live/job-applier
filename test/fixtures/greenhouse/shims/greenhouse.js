// Behaviour of the hosted Greenhouse form that the driver depends on, without vendor JS:
//  - react-select style comboboxes that commit only when an option is chosen;
//  - the location autocomplete, which sets hidden latitude/longitude on a pick;
//  - a resume upload that shows the file name once the server accepted it;
//  - buttons that must never be clicked in dry-run (recorded in window.__fixture.clicks).
(() => {
  const $ = (id) => document.getElementById(id);
  const model = {};
  const clicks = [];
  window.__fixture = { model, clicks };

  const places = {
    'Springfield, Exampleland': ['10.5', '20.25'],
    'Shelbyville, Exampleland': ['11.75', '21.5'],
  };

  // job-boards-extra.html: a required question no profile answers, in the job-boards layout.
  if (window.location.pathname.endsWith('/job-boards-extra.html')) {
    const field = document.createElement('div');
    field.className = 'field-wrapper';
    field.innerHTML = `
      <div class="text-input-wrapper"><div class="input-wrapper">
        <label for="favourite-colour" class="label label">Favourite colour<span aria-hidden="true">*</span></label>
        <input id="favourite-colour" class="input input__single-line" aria-required="true" type="text">
      </div></div>`;
    document.querySelectorAll('.application--questions')[1].append(field);
  }

  if (window.location.pathname.endsWith('/extra.html')) {
    const field = document.createElement('div');
    field.className = 'field';
    field.innerHTML = `
      <label for="referral">How did you hear about us? *</label>
      <div class="select-shell" data-options='["LinkedIn","Referral","Job board"]'>
        <input id="referral" role="combobox" aria-expanded="false" aria-controls="referral-listbox" autocomplete="off">
        <ul id="referral-listbox" role="listbox" hidden></ul>
        <div class="select__single-value" id="referral-value"></div>
      </div>`;
    $('custom_fields').append(field);
    const arrangement = document.createElement('div');
    arrangement.className = 'field';
    arrangement.innerHTML = `
      <label for="arrangement">Preferred work arrangement *</label>
      <select id="arrangement">
        <option value="">Select...</option>
        <option value="remote">Remote</option>
        <option value="hybrid">Hybrid</option>
      </select>`;
    $('custom_fields').append(arrangement);
    const languages = document.createElement('div');
    languages.className = 'field';
    languages.innerHTML = `
      <span>Which languages do you write? *</span>
      <label><input type="checkbox" name="languages" value="a"> Alpha</label>
      <label><input type="checkbox" name="languages" value="b"> Beta</label>`;
    $('custom_fields').append(languages);
  }

  // Radios and checkboxes report the label of what is checked, under the group's name.
  for (const element of document.querySelectorAll('input[type=radio], input[type=checkbox]')) {
    element.addEventListener('change', () => {
      model[element.name] = [...document.querySelectorAll(`input[name="${element.name}"]:checked`)]
        .map((box) => box.parentElement.textContent.trim()).join('|');
    });
  }

  // Plain controls report through events, as framework-managed inputs do.
  for (const element of document.querySelectorAll('input[type=text], input[type=email], input[type=tel], textarea, select')) {
    for (const type of ['input', 'change']) {
      element.addEventListener(type, () => { model[element.id] = element.value; });
    }
  }

  function combobox(shell) {
    const input = shell.querySelector('input[role=combobox]');
    const listbox = shell.querySelector('[role=listbox]');
    const value = shell.querySelector('.select__single-value');
    const isPlaces = 'places' in shell.dataset;
    const choices = isPlaces ? Object.keys(places) : JSON.parse(shell.dataset.options);

    const close = () => {
      listbox.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };
    const pick = (label) => {
      close();
      input.value = '';
      if (isPlaces && $('job_application_latitude')) {
        input.value = label;
        const [latitude, longitude] = places[label];
        $('job_application_latitude').value = latitude;
        $('job_application_longitude').value = longitude;
      } else {
        value.textContent = label;
      }
      model[input.id] = label;
      // Some answers reveal a follow-up question.
      if (shell.dataset.reveals) $(shell.dataset.reveals).hidden = label !== 'No';
    };
    const open = () => {
      const query = input.value.trim().toLowerCase();
      // Suggestions come from a search; the plain selects list everything.
      const labels = isPlaces && !query ? [] : choices.filter((label) => label.toLowerCase().includes(query));
      listbox.replaceChildren(...labels.map((label) => {
        const option = document.createElement('li');
        option.setAttribute('role', 'option');
        option.textContent = label;
        option.addEventListener('mousedown', (event) => event.preventDefault());
        option.addEventListener('click', () => pick(label));
        return option;
      }));
      listbox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };
    input.addEventListener('input', () => {
      if (isPlaces) {
        // New search text invalidates the earlier pick, as the real autocomplete does.
        if ($('job_application_latitude')) {
          $('job_application_latitude').value = '';
          $('job_application_longitude').value = '';
        } else value.textContent = '';
        model[input.id] = '';
      }
      open();
    });
    input.addEventListener('click', open);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
      if (event.key === 'Enter') {
        event.preventDefault();
        listbox.querySelector('[role=option]')?.click();
      }
    });
    // Typed text that was never picked is discarded; the last pick stays.
    input.addEventListener('blur', () => {
      close();
      if (!isPlaces) input.value = '';
    });
  }
  document.querySelectorAll('.select-shell').forEach(combobox);

  // The hidden file input sits behind a button; the name shows once the server took the file.
  for (const button of document.querySelectorAll('[data-attach]')) {
    const input = $(button.dataset.attach);
    button.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      const body = new FormData();
      body.append(input.id, file);
      const response = await fetch('/upload', { method: 'POST', body });
      if (!response.ok) return;
      // The job-boards layout shows the name inside its upload group instead.
      const name = input.parentElement.querySelector('.filename')
        ?? input.closest('.file-upload')?.querySelector('.file-upload__name');
      if (name) name.textContent = file.name;
      model[input.id] = file.name;
    });
  }

  for (const button of document.querySelectorAll('#send-code, #resend-code, #submit, button[type=submit]')) {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      clicks.push(button.id || 'submit');
    });
  }
  $('application-form').addEventListener('submit', (event) => {
    event.preventDefault();
    clicks.push('submit');
  });
})();
