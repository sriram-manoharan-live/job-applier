// Custom widgets: react-select combobox, Workday-style prompt, multiselect, location autocomplete.
// Each commits to the model only when an option is chosen, never from typed text alone.
(() => {
  const fixture = window.__fixture;
  const $ = (id) => document.getElementById(id);

  function renderOptions(listbox, labels, onPick) {
    listbox.replaceChildren(
      ...labels.map((label) => {
        const option = document.createElement('li');
        option.setAttribute('role', 'option');
        option.textContent = label;
        // Keep focus in the input so its blur handler does not close the list before the click.
        option.addEventListener('mousedown', (event) => event.preventDefault());
        option.addEventListener('click', () => onPick(label));
        return option;
      }),
    );
  }

  const matching = (options, query) =>
    options.filter((o) => o.toLowerCase().includes(query.trim().toLowerCase()));

  // An input with role=combobox: filters on input, picks on click or Enter, closes on Escape/blur.
  function combobox({ input, listbox, options, onType, onPick, onClose }) {
    const close = () => {
      listbox.hidden = true;
      input.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
      renderOptions(listbox, options(input.value), (label) => {
        close();
        onPick(label);
      });
      listbox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };
    input.addEventListener('input', () => {
      onType?.();
      open();
    });
    input.addEventListener('click', open);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!listbox.hidden) listbox.querySelector('[role="option"]')?.click();
      } else if (event.key === 'Escape') {
        close();
      }
    });
    input.addEventListener('blur', () => {
      close();
      onClose?.();
    });
  }

  // react-select: unchosen typed text is discarded on blur; the last chosen option is kept.
  const skills = ['TypeScript', 'Rust', 'Go', 'Python'];
  const skill = $('skill');
  fixture.register('skill', skill);
  combobox({
    input: skill,
    listbox: $('skill-listbox'),
    options: (query) => matching(skills, query),
    onPick: (label) => {
      skill.value = label;
      $('skill-value').value = label;
      fixture.set('skill', label);
    },
    onClose: () => {
      skill.value = fixture.model.skill;
    },
  });

  // Workday prompt popup: button opens a searchable listbox; the choice renders as a pill.
  // Results arrive after a short delay, like Workday's server-side search; Enter commits the first.
  const sources = ['Job board', 'Company website', 'Employee referral', 'Other'];
  const source = $('source');
  const popup = $('source-popup');
  const search = $('source-search');
  fixture.register('source', source);
  let pending;
  const closePrompt = () => {
    clearTimeout(pending); // a search still in flight must not render into the closed popup
    popup.hidden = true;
    source.setAttribute('aria-expanded', 'false');
  };
  const listSources = () => {
    clearTimeout(pending);
    $('source-listbox').replaceChildren();
    pending = setTimeout(() => {
      renderOptions($('source-listbox'), matching(sources, search.value), (label) => {
        $('source-pill').textContent = label;
        fixture.set('source', label);
        closePrompt();
      });
    }, 100);
  };
  source.addEventListener('click', () => {
    search.value = '';
    listSources();
    popup.hidden = false;
    source.setAttribute('aria-expanded', 'true');
    search.focus();
  });
  search.addEventListener('input', listSources);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePrompt();
    if (event.key === 'Enter') {
      event.preventDefault();
      $('source-listbox').querySelector('[role="option"]')?.click();
    }
  });
  document.addEventListener('mousedown', (event) => {
    if (!popup.hidden && !popup.contains(event.target) && event.target !== source) closePrompt();
  });

  // Searchable multiselect with removable chips.
  const languages = ['English', 'French', 'German', 'Hindi', 'Spanish', 'Tamil'];
  const languageInput = $('languages');
  const selected = [];
  fixture.register('languages', languageInput, selected);
  const renderChips = () => {
    $('languages-chips').replaceChildren(
      ...selected.map((label) => {
        const chip = document.createElement('li');
        chip.textContent = label;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove ${label}`);
        remove.textContent = '×';
        remove.addEventListener('click', () => {
          selected.splice(selected.indexOf(label), 1);
          fixture.set('languages', selected);
          renderChips();
        });
        chip.append(remove);
        return chip;
      }),
    );
  };
  combobox({
    input: languageInput,
    listbox: $('languages-listbox'),
    options: (query) => matching(languages, query).filter((l) => !selected.includes(l)),
    onPick: (label) => {
      selected.push(label);
      fixture.set('languages', selected);
      languageInput.value = '';
      renderChips();
    },
    onClose: () => {
      languageInput.value = '';
    },
  });

  // Location autocomplete: choosing a suggestion sets the hidden coordinates.
  const places = {
    'Springfield, Exampleland': ['10.5', '20.25'],
    'Shelbyville, Exampleland': ['11.75', '21.5'],
    'Ogdenville, Exampleland': ['12.125', '22.5'],
  };
  const location = $('location');
  fixture.register('location', location);
  const setCoordinates = (latitude, longitude) => {
    $('latitude').value = latitude;
    $('longitude').value = longitude;
  };
  combobox({
    input: location,
    listbox: $('location-listbox'),
    options: (query) => (query.trim() ? matching(Object.keys(places), query) : []),
    onType: () => {
      fixture.set('location', '');
      setCoordinates('', '');
    },
    onPick: (label) => {
      location.value = label;
      setCoordinates(...places[label]);
      fixture.set('location', label);
    },
  });
})();
