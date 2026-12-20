// The profile editor: one form for the profile schema v1, saved through PUT /api/profile (validated by the same
// schema as the CLI). Invalid fields are marked with the server's reason; no value is ever shown in a message.
import { el, request, rolePicker, say, withRole } from './api.js';
import { importPanel } from './import.js';
import { changedFields, fromProfile, issueField, rowIndexes, SECTIONS, toProfile } from './profile-form.js';

const inputId = (name) => `field-${name.replace(/\./g, '-')}`;

// SRI-124: the browser's autofill must never write a profile value. Controls carry no `name` and no `type="email"`
// for its heuristics to key on (Chrome ignores autocomplete="off" on contact fields), and password-manager extensions
// are told to stay away. The save confirmation below is the backstop.
function input(name, field, value) {
  const id = inputId(name);
  const attributes = {
    id, 'data-path': name, autocomplete: 'off', 'data-lpignore': 'true', 'data-1p-ignore': 'true',
    ...(field.required && { 'aria-required': 'true' }),
  };
  let control;
  if (field.type === 'checkbox') {
    control = el('input', { ...attributes, type: 'checkbox' });
    control.checked = value === true;
  } else if (field.type === 'textarea') {
    control = el('textarea', { ...attributes, rows: '3' });
    control.value = value ?? '';
  } else {
    control = el('input', { ...attributes, type: 'text', ...(field.type === 'email' && { inputmode: 'email' }) });
    control.value = value ?? '';
  }
  const label = el('label', { for: id, text: `${field.label}${field.required ? ' *' : ''}` });
  return el('div', { class: field.type === 'checkbox' ? 'field check' : 'field' }, label, control);
}

/**
 * @param {HTMLElement} root
 * @param {{ onDummy: (dummy: boolean) => void, onSaved: () => void }} hooks
 */
export function profileEditor(root, hooks) {
  let base = {};
  let entries = {};
  /** The stored profile's entries, which a save is compared with: a dummy loaded into the form is not stored. */
  let stored = {};
  const form = el('form', { id: 'profile-form', novalidate: true });
  const errors = el('div', { id: 'profile-errors', role: 'alert' });
  const status = el('p', { id: 'profile-status', role: 'status' });
  // SRI-124: every change is listed before it is written, so a value the browser autofilled cannot slip in.
  const changeList = el('ul', { id: 'profile-changes' });
  const confirmSave = el('button', { type: 'button', id: 'confirm-save', text: 'Save these changes' });
  const cancelSave = el('button', { type: 'button', id: 'cancel-save', text: 'Cancel' });
  const confirm = el('dialog', { id: 'profile-confirm', 'aria-labelledby': 'profile-confirm-title' },
    el('h2', { id: 'profile-confirm-title', text: 'Save these changes?' }),
    el('p', { text: 'Check each value: anything you did not type yourself (browser autofill) should be cancelled.' }),
    changeList, el('div', { class: 'toolbar' }, confirmSave, cancelSave));
  let pending;
  const dummy = el('button', { type: 'button', id: 'load-dummy', text: 'Load dummy profile' });
  // With role profiles, the form shows the chosen role over the shared base; a save splits it back (R55).
  const picker = rolePicker('profile-role', 'Role profile', () => void load());
  const shared = el('p', {
    id: 'profile-shared', class: 'note', hidden: true,
    text: 'Name, contact, address, links, work authorization, education and voluntary answers are shared by every role, unless this role overrides them.',
  });
  const imports = importPanel({ role: () => picker.value, onApplied: () => { hooks.onSaved(); return load(); } });
  root.replaceChildren(imports.node, el('div', { class: 'toolbar' }, picker.node, dummy), shared, errors, form, status, confirm);

  /** The form as entries, so a re-render (adding a row) keeps what was typed. */
  function collect() {
    const collected = {};
    for (const control of form.querySelectorAll('[data-path]')) {
      collected[control.dataset.path] = control.type === 'checkbox' ? control.checked : control.value;
    }
    return collected;
  }

  function render() {
    const children = [];
    for (const section of SECTIONS) {
      const fieldset = el('fieldset', { id: `section-${section.id}` }, el('legend', { text: section.title }));
      if (section.repeat) {
        const { repeat } = section;
        for (const index of rowIndexes(entries, repeat)) {
          const row = el('div', { class: 'row', 'data-row': `${repeat}.${index}` });
          for (const field of section.fields) {
            const name = `${repeat}.${index}.${field.name}`;
            row.append(input(name, field, entries[name]));
          }
          const remove = el('button', { type: 'button', class: 'remove', text: `Remove ${section.title.toLowerCase()}` });
          remove.addEventListener('click', () => {
            entries = collect();
            for (const name of Object.keys(entries)) if (name.startsWith(`${repeat}.${index}.`)) delete entries[name];
            render();
          });
          row.append(remove);
          fieldset.append(row);
        }
        const add = el('button', { type: 'button', id: `add-${repeat}`, text: `Add ${section.title.toLowerCase()}` });
        add.addEventListener('click', () => {
          entries = collect();
          const next = Math.max(-1, ...rowIndexes(entries, repeat)) + 1;
          entries[`${repeat}.${next}.${section.fields[0].name}`] = '';
          render();
        });
        fieldset.append(add);
      } else {
        for (const field of section.fields) fieldset.append(input(field.name, field, entries[field.name]));
      }
      children.push(fieldset);
    }
    children.push(el('button', { type: 'submit', id: 'save-profile', text: 'Save profile' }));
    form.replaceChildren(...children);
  }

  function clearIssues() {
    errors.replaceChildren();
    for (const node of form.querySelectorAll('.field-error')) node.remove();
    for (const node of form.querySelectorAll('[aria-invalid]')) node.removeAttribute('aria-invalid');
  }

  function showIssues(issues, submitted) {
    const list = el('ul');
    for (const issue of issues) {
      list.append(el('li', { text: `${issue.file ? `${issue.file} ` : ''}${issue.path}: ${issue.message}` }));
      const name = issueField(issue.path, submitted);
      const control = name && form.querySelector(`#${inputId(name)}`);
      if (!control) continue;
      control.setAttribute('aria-invalid', 'true');
      control.after(el('span', { class: 'field-error', text: issue.message }));
    }
    errors.replaceChildren(el('p', { text: 'The profile was not saved. Fix these fields:' }), list);
  }

  /** Shows a profile in the form; the banner follows the stored profile only, never one that is just in the form. */
  function show(profile, isStored = true) {
    base = profile;
    entries = fromProfile(profile);
    if (isStored) {
      stored = entries;
      hooks.onDummy(profile.dummy === true);
    }
    render();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearIssues();
    const submitted = collect();
    const changes = changedFields(stored, submitted);
    if (!changes.length) {
      say(status, 'Nothing changed: there is nothing to save.');
      return;
    }
    pending = submitted;
    changeList.replaceChildren(...changes.map(({ path, label, from, to }) =>
      el('li', { 'data-path': path, text: `${label} (${path}): ${from} -> ${to}` })));
    say(status, '');
    confirm.showModal();
  });

  function cancel() {
    pending = undefined;
    say(status, 'Not saved. Nothing was written.');
  }
  cancelSave.addEventListener('click', () => {
    confirm.close();
    cancel();
  });
  // Escape closes the dialog too.
  confirm.addEventListener('cancel', cancel);

  confirmSave.addEventListener('click', () => {
    const submitted = pending;
    pending = undefined;
    confirm.close();
    if (submitted) save(submitted);
  });

  function save(submitted) {
    say(status, 'Saving…');
    const profile = toProfile(submitted, base);
    request('PUT', withRole('/api/profile', picker.value), { profile }).then((saved) => {
      show(saved.profile);
      say(status, 'Profile saved. The previous version was kept as a backup.');
      hooks.onSaved();
    }, (error) => {
      if (error.issues?.length) showIssues(error.issues, submitted);
      say(status, error.message, true);
    });
  }

  dummy.addEventListener('click', () => {
    clearIssues();
    request('GET', '/api/profile/dummy').then(({ profile }) => {
      // Only what the dummy sets is replaced: the stored answers, résumé path and other keys the form does not show stay.
      show({
        ...base, ...profile, answers: base.answers ?? {},
        workAuthorization: { ...base.workAuthorization, ...profile.workAuthorization },
      }, false);
      say(status, 'Dummy profile loaded into the form. Nothing is saved until you press Save profile.');
    }, (error) => say(status, error.message, true));
  });

  async function load() {
    try {
      const { layered } = await picker.load();
      shared.hidden = !layered;
      const { profile } = await request('GET', withRole('/api/profile', picker.value));
      clearIssues();
      show(profile);
      say(status, '');
      await imports.load();
    } catch (error) {
      say(status, error.message, true);
    }
  }

  return { load };
}
