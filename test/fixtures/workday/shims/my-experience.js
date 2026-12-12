// The My Experience slot: repeaters (add / delete), split dates, a skills multiselect, a resume
// upload and a simulation of Workday's "autofill with resume" parser. State lives in plain objects
// that change only on real events; `window.__fixture.experience()` returns it for assertions.
//   ?parsed=1     the parser already ran: its entries are on the page, and an upload adds nothing
//   ?noparse=1    the upload is accepted but parses nothing
//   ?hide=<id>    leave that field's container (formField-<id>) out of new entries
//   ?stuck=1      Delete buttons and pill remove buttons do nothing
//   ?busy=1       the parser starts and never finishes
//   ?noconfirm=1  the upload is taken (and parsed) but its file name is never shown
(() => {
  const fixture = window.__fixture;
  const slot = document.getElementById('slot');
  if (!fixture || !slot) return;
  const params = new window.URLSearchParams(window.location.search);
  const selector = (id) => `[data-automation-id="${id}"]`;
  const labelsOf = (node) => (node.dataset.options ? node.dataset.options.split('|') : []);

  // What the parser finds in the synthetic resume: duplicates of real entries and stale values.
  const parsed = {
    experience: [
      { title: 'Staff Engineer', company: 'Example Corp', location: 'Old City', start: '01/2015', end: '02/2016', description: 'Stale parsed text' },
      { title: 'Staff Engineer', company: 'Example Corp', location: 'Elsewhere', start: '05/2014', end: '06/2014', description: 'A duplicate' },
      { title: 'Intern', company: 'Defunct LLC', start: '06/2010', current: true, description: 'Stale entry' },
    ],
    education: [
      { school: 'Example University', degree: 'Bachelor of Science', field: 'Old Field', gpa: '2.0', startYear: '2008', endYear: '2012' },
      { school: 'Example University', degree: 'Bachelor of Science', gpa: '1.0' },
    ],
    websites: [{ url: 'https://sandbox.example/qa-one' }, { url: 'https://sandbox.example/qa-one/' }],
    skills: ['TypeScript', 'Rust'],
  };

  let list; // the dropdown list, shared with the other steps' dropdowns when they made one
  function openDropdown(button, choose) {
    list = document.querySelector(selector('dropdownList')) ?? document.body.appendChild(Object.assign(
      document.createElement('ul'), { role: 'listbox' }));
    list.setAttribute('data-automation-id', 'dropdownList');
    list.setAttribute('aria-label', 'Options');
    list.replaceChildren(...labelsOf(button).map((label) => {
      const item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.textContent = label;
      item.addEventListener('mousedown', (event) => event.preventDefault());
      item.addEventListener('click', () => {
        choose(label);
        list.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      });
      return item;
    }));
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }

  function wire(root) {
    const section = root.querySelector(selector('applyFlowMyExpPage'));
    const states = { experience: [], education: [], websites: [] };
    const skills = [];
    let serial = 0;
    fixture.experience = () => ({
      ...Object.fromEntries(Object.entries(states).map(([kind, items]) => [kind, items.map((item) => ({ ...item }))])),
      skills: [...skills],
    });

    function wirePanel(panel, state) {
      // An empty entry starts with every value empty, as a framework's model would.
      for (const control of panel.querySelectorAll('[data-key]')) state[control.dataset.key] = control.type === 'checkbox' ? false : '';
      for (const date of panel.querySelectorAll('[data-date]')) state[date.dataset.date] = '';
      for (const control of panel.querySelectorAll('input[data-key], textarea[data-key]')) {
        if (control.type === 'checkbox') {
          control.addEventListener('change', () => {
            state[control.dataset.key] = control.checked;
            const end = panel.querySelector('[data-date="end"]');
            end.hidden = control.checked;
            if (control.checked) writers.end('');
          });
        } else {
          for (const type of ['input', 'change']) control.addEventListener(type, () => { state[control.dataset.key] = control.value; });
        }
      }
      for (const date of panel.querySelectorAll('[data-date]')) {
        const [month, year] = date.querySelectorAll('input');
        const update = () => {
          const valid = /^(0[1-9]|1[0-2])$/.test(month.value) && /^(19|20)\d\d$/.test(year.value);
          state[date.dataset.date] = valid ? `${month.value}/${year.value}` : '';
        };
        for (const input of [month, year]) for (const type of ['input', 'change']) input.addEventListener(type, update);
      }
      const dropdown = panel.querySelector('[data-dropdown]');
      dropdown?.addEventListener('click', () => {
        if (dropdown.getAttribute('aria-expanded') === 'true') {
          list.hidden = true;
          dropdown.setAttribute('aria-expanded', 'false');
          return;
        }
        openDropdown(dropdown, (label) => {
          dropdown.textContent = label;
          state.degree = label;
        });
      });
      // Values the page itself puts in (the parser), written the way the user's typing would.
      const writers = {
        end(value) {
          const [month, year] = panel.querySelectorAll('[data-date="end"] input');
          [month.value, year.value] = value ? value.split('/') : ['', ''];
          state.end = value;
        },
      };
      return (data) => {
        for (const [key, value] of Object.entries(data)) {
          if (key === 'current') {
            const box = panel.querySelector('[data-key="current"]');
            if (!box) continue;
            box.checked = value;
            box.dispatchEvent(new window.Event('change'));
          } else if (key === 'start' || key === 'end') {
            const [month, year] = panel.querySelectorAll(`[data-date="${key}"] input`);
            if (!month) continue;
            [month.value, year.value] = value.split('/');
            state[key] = value;
          } else if (key === 'degree') {
            const dropdown = panel.querySelector('[data-dropdown]');
            if (!dropdown) continue;
            dropdown.textContent = value;
            state.degree = value;
          } else {
            const control = panel.querySelector(`[data-key="${key}"]`);
            if (!control) continue; // a tenant's form without this field
            control.value = value;
            state[key] = value;
          }
        }
      };
    }

    for (const part of section.querySelectorAll('[data-kind]')) {
      const kind = part.dataset.kind;
      const addPanel = (data = {}) => {
        const panel = part.querySelector('template').content.firstElementChild.cloneNode(true);
        panel.setAttribute('data-automation-id', `${part.dataset.prefix}${++serial}`);
        if (params.get('hide')) panel.querySelector(selector(`formField-${params.get('hide')}`))?.remove();
        const state = {};
        states[kind].push(state);
        part.insertBefore(panel, part.querySelector(selector('add-button')));
        const write = wirePanel(panel, state);
        write(data);
        panel.querySelector(selector('panel-set-delete-button')).addEventListener('click', () => {
          fixture.clicks.push('delete');
          if (params.get('stuck')) return;
          states[kind].splice(states[kind].indexOf(state), 1);
          panel.remove();
        });
      };
      part.querySelector(selector('add-button')).addEventListener('click', () => {
        fixture.clicks.push('add');
        addPanel();
      });
      part.addPanel = addPanel;
    }

    // Skills: a search box with options, chosen skills shown as pills.
    const skillsSection = section.querySelector(selector('skillsSection'));
    const search = skillsSection.querySelector(selector('skillsPrompt'));
    const results = skillsSection.querySelector(selector('promptOptions'));
    const pills = skillsSection.querySelector('[data-pills]');
    function addPill(label) {
      if (skills.includes(label)) return;
      skills.push(label);
      const pill = document.createElement('div');
      pill.setAttribute('data-automation-id', 'selectedItem');
      pill.innerHTML = '<span></span><button type="button" data-automation-id="delete-pill" aria-label="Remove">×</button>';
      pill.firstElementChild.textContent = label;
      pill.querySelector('button').addEventListener('click', () => {
        if (params.get('stuck')) return;
        skills.splice(skills.indexOf(label), 1);
        pill.remove();
      });
      pills.append(pill);
    }
    let pending;
    const showResults = () => {
      clearTimeout(pending);
      results.replaceChildren();
      pending = setTimeout(() => {
        const query = search.value.trim().toLowerCase();
        results.replaceChildren(...labelsOf(search).filter((label) => label.toLowerCase().includes(query)).map((label) => {
          const item = document.createElement('li');
          item.setAttribute('role', 'option');
          item.textContent = label;
          item.addEventListener('mousedown', (event) => event.preventDefault());
          item.addEventListener('click', () => {
            addPill(label);
            search.value = '';
            results.hidden = true;
          });
          return item;
        }));
        results.hidden = false;
      }, 100);
    };
    search.addEventListener('input', showResults);
    search.addEventListener('focus', showResults);
    search.addEventListener('blur', () => {
      clearTimeout(pending);
      results.hidden = true;
    });

    const inject = () => {
      for (const kind of Object.keys(states)) {
        const part = section.querySelector(`[data-kind="${kind}"]`);
        for (const entry of parsed[kind]) part.addPanel(entry);
      }
      parsed.skills.forEach(addPill);
    };
    if (params.get('parsed')) inject();

    const upload = section.querySelector(selector('file-upload-input-ref'));
    upload.addEventListener('change', () => {
      if (!params.get('noconfirm')) section.querySelector(selector('file-upload-successful')).textContent = upload.files[0].name;
      if (params.get('parsed') || params.get('noparse')) return;
      // The parser starts a moment after the upload shows, runs for a while, then fills the
      // entries in on its own.
      setTimeout(() => {
        section.setAttribute('aria-busy', 'true');
        if (params.get('busy')) return;
        setTimeout(() => {
          inject();
          section.setAttribute('aria-busy', 'false');
        }, 400);
      }, 200);
    });
  }

  new window.MutationObserver(() => {
    const section = slot.querySelector(selector('applyFlowMyExpPage'));
    if (section && !section.hasAttribute('data-wired')) {
      section.setAttribute('data-wired', '');
      wire(slot);
    }
  }).observe(slot, { childList: true });
})();
