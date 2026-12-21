// The profile editor: one form for the profile schema v1, saved through PUT /api/profile (validated by the same
// schema as the CLI). Invalid fields are marked with the server's reason; no value is ever shown in a message.
import { el, request, rolePicker, say, withRole } from './api.js';
import { importPanel } from './import.js';
import { changedFields, fromProfile, issueField, onboardingNotice, rowIndexes, SECTIONS, toProfile } from './profile-form.js';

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
  } else if (field.type === 'yesno') {
    control = el('select', attributes,
      el('option', { value: '', text: 'Choose…' }), el('option', { value: 'yes', text: 'Yes' }), el('option', { value: 'no', text: 'No' }));
    control.value = value ?? '';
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
 * @param {{ onDummy: (dummy: boolean) => void, onSaved: () => void, onProgress?: () => void }} hooks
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
  // First run (R55 onboarding): where the profile stands, and the first role when there is none yet.
  const notice = el('p', { id: 'onboarding', class: 'notice', role: 'status', hidden: true });
  const roleName = el('input', { id: 'new-role-name', type: 'text', autocomplete: 'off', 'aria-required': 'true' });
  const makeDefault = el('input', { id: 'new-role-default', type: 'checkbox', checked: true });
  const createStatus = el('p', { id: 'new-role-status', role: 'status' });
  const create = el('form', { id: 'new-role', novalidate: true, hidden: true },
    el('h2', { text: 'Create your first role' }),
    el('div', { class: 'field' }, el('label', { for: 'new-role-name', text: 'Role name (for example: Software Engineer)' }), roleName),
    el('div', { class: 'field check' }, makeDefault, el('label', { for: 'new-role-default', text: 'Use it as the default role' })),
    el('button', { type: 'submit', id: 'create-role', text: 'Create role' }), createStatus);
  const editor = el('div', { id: 'profile-editor' }, imports.node, el('div', { class: 'toolbar' }, picker.node, dummy), shared, errors, form, status, confirm);
  const batch = batchSetup(async (slug) => {
    await picker.load();
    picker.select.value = slug;
    hooks.onProgress?.();
    return load();
  });
  root.replaceChildren(notice, create, batch, editor);

  create.addEventListener('submit', (event) => {
    event.preventDefault();
    say(createStatus, 'Creating…');
    request('POST', '/api/roles', { name: roleName.value, makeDefault: makeDefault.checked }).then(() => {
      roleName.value = '';
      say(createStatus, '');
      hooks.onProgress?.();
      return load();
    }, (error) => say(createStatus, error.message, true));
  });

  /** Shows where the profile stands; returns whether there is a role to edit. */
  function showProgress(state) {
    const text = onboardingNotice(state);
    notice.hidden = !text;
    notice.textContent = text ?? '';
    create.hidden = !state.needsRole;
    editor.hidden = state.needsRole === true;
    return !state.needsRole;
  }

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
      if (saved.complete !== undefined) showProgress(saved);
      say(status, saved.complete === false
        ? 'Saved. Your profile is not finished yet: see what is still missing above.'
        : 'Profile saved. The previous version was kept as a backup.');
      hooks.onSaved();
      hooks.onProgress?.();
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
      batch.hidden = !layered;
      shared.hidden = !layered;
      const state = await request('GET', withRole('/api/onboarding', picker.value));
      if (state.needsRole) {
        showProgress(state);
        return;
      }
      const loaded = await request('GET', withRole('/api/profile', picker.value));
      clearIssues();
      show(loaded.profile);
      // Publish progress only once the form reflects the imported values.
      showProgress(loaded.complete !== undefined ? loaded : state);
      say(status, '');
      await imports.load();
    } catch (error) {
      say(status, error.message, true);
    }
  }

  return { load };
}

function batchSetup(saved) {
  const titles = el('input', { 'aria-label': 'Role titles', placeholder: 'Software Engineer Lead, Engineering Director' });
  const start = el('button', { type: 'button', text: 'Prepare drafts' });
  const status = el('p', { role: 'status' });
  const review = el('div');
  const node = el('details', { hidden: true },
    el('summary', { text: 'Create role profiles from my resume' }),
    el('p', { text: 'Use resume.pdf in your job-applier home. Separate new role titles with commas.' }),
    titles, start, status, review);
  const setup = (body) => request('POST', '/api/roles/setup', body);
  start.onclick = async () => {
    start.disabled = true;
    review.replaceChildren();
    say(status, 'Checking resume…');
    try {
      const { id, cost } = await setup({ titles: titles.value });
      if (!window.confirm(cost + '. Send your resume, profile and sources to the model?')) return say(status, 'Nothing sent.');
      say(status, 'Drafting roles…');
      const { changes, proposals } = await setup({ id, consent: true });
      say(status, 'Review shared changes and select each role to save. Review individual AI answers on Answers before submitting.');
      review.append(el('h3', { text: 'Shared changes' }));
      for (const change of changes) review.append(el('p', { text: change.label + ' — ' + change.quote }));
      const choices = proposals.map(({ slug, title, draft, answers }) => {
        const choice = el('input', { type: 'checkbox', value: slug });
        const section = el('fieldset', {}, el('legend', { text: title }),
          el('h4', { text: draft?.headline ?? 'No suggested headline' }),
          el('p', { text: draft?.summary ?? '' }), el('p', { text: draft?.skills.join(', ') ?? '' }));
        for (const [question, value] of Object.entries(answers)) section.append(el('p', { text: question + ' — ' + value }));
        section.append(el('label', {}, choice, ' Save ' + title));
        review.append(section);
        return choice;
      });
      const save = el('button', { type: 'button', text: 'Save selected roles and shared changes' });
      save.onclick = async () => {
        save.disabled = start.disabled = true;
        try {
          const selected = choices.filter((choice) => choice.checked).map((choice) => choice.value);
          const { role } = await setup({ id, selected });
          review.replaceChildren();
          titles.value = '';
          say(status, 'Roles saved.');
          await saved(role);
        } catch (error) {
          say(status, error.message, true);
        } finally {
          save.disabled = start.disabled = false;
        }
      };
      review.append(save);
    } catch (error) {
      say(status, error.message, true);
    } finally {
      start.disabled = false;
    }
  };
  return node;
}
