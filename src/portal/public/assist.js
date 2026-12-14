// The answer panel (R52): for a job board posting the candidate applies to themselves (Indeed Apply, LinkedIn Easy
// Apply…). Every profile value and saved answer the board's form usually asks, each with a Copy button. The board's
// page is open in the candidate's own browser: nothing here requests, reads or drives it. Text only (textContent).
import { el, request, say } from './api.js';
import { assistGroups } from './view.ts';

/** Copies a value to the clipboard; says so in `status`. */
async function copy(value, label, status) {
  try {
    await navigator.clipboard.writeText(value);
    say(status, `Copied ${label}.`);
  } catch {
    say(status, `Could not copy ${label}: select it and copy it yourself.`, true);
  }
}

function fieldRow(field, index, status) {
  const id = `assist-value-${index}`;
  const value = field.multiline
    ? el('textarea', { id, readonly: true, rows: '4', class: 'assist-value', text: field.value })
    : el('input', { id, readonly: true, type: 'text', class: 'assist-value', value: field.value });
  const button = el('button', { type: 'button', class: 'copy', 'data-field': field.id, 'aria-label': `Copy ${field.label}`, text: 'Copy' });
  button.addEventListener('click', () => void copy(field.value, field.label, status));
  return el('li', { class: 'assist-field', 'data-field': field.id },
    el('label', { for: id, text: field.label }), value, button,
    ...(field.source === 'computed' ? [el('span', { class: 'note', text: ' (worked out from your experience dates)' })] : []));
}

/**
 * @param {string} appId
 * @param {{ open: boolean, onApplied: () => Promise<void>, onChanged: () => Promise<void> }} hooks
 */
export function assistPanel(appId, hooks) {
  const status = el('p', { id: 'assist-status', role: 'status', 'aria-live': 'polite' });
  const fields = el('div', { id: 'assist-fields' });
  const job = el('form', { id: 'assist-job' });
  const node = el('section', { id: 'assist', 'aria-labelledby': 'assist-heading' },
    el('h3', { id: 'assist-heading', text: 'Assisted apply' }), status, job, fields);
  let role = null;

  function jobForm(application) {
    const company = el('input', { id: 'assist-company', type: 'text', maxlength: '500', value: application.company });
    const title = el('input', { id: 'assist-title', type: 'text', maxlength: '500', value: application.title ?? '' });
    job.replaceChildren(
      el('div', { class: 'field' }, el('label', { for: 'assist-company', text: 'Company' }), company),
      el('div', { class: 'field' }, el('label', { for: 'assist-title', text: 'Job title' }), title),
      el('button', { type: 'submit', id: 'assist-job-save', text: 'Save job details' }));
    job.onsubmit = (event) => {
      event.preventDefault();
      request('POST', `/api/applications/${appId}/assist/job`, { company: company.value, title: title.value })
        .then(() => hooks.onChanged(), (error) => say(status, error.message, true));
    };
  }

  /** "Add a question": the board asks something no saved answer covers. Save it, or have Claude draft it first. */
  function questionForm() {
    const question = el('input', { id: 'assist-question', type: 'text', maxlength: '500', autocomplete: 'off' });
    const answer = el('textarea', { id: 'assist-answer', rows: '4' });
    const save = el('button', { type: 'submit', id: 'assist-save', text: 'Save answer' });
    const draft = el('button', { type: 'button', id: 'assist-draft', text: 'Draft with AI' });
    const reject = el('button', { type: 'button', id: 'assist-reject', hidden: true, text: 'Reject draft' });
    const note = el('p', { id: 'assist-draft-note', class: 'note', hidden: true,
      text: 'AI draft from your own resume, LinkedIn export and profile. Check it, edit it if needed, then accept it to save it.' });
    const form = el('form', { id: 'assist-add' }, el('h4', { text: 'Add a question' }),
      el('div', { class: 'field' }, el('label', { for: 'assist-question', text: 'Question the board asks' }), question),
      el('div', { class: 'field' }, el('label', { for: 'assist-answer', text: 'Your answer' }), answer),
      note, save, ' ', draft, ' ', reject);
    /** The draft waiting for the candidate's decision, if any. */
    let pending = null;
    const drafting = (on) => {
      note.hidden = reject.hidden = !on;
      save.textContent = on ? 'Accept draft' : 'Save answer';
    };
    const role$ = () => (role ? { role } : {});
    draft.addEventListener('click', () => {
      draft.disabled = true;
      say(status, 'Drafting…');
      request('POST', `/api/applications/${appId}/assist/draft`, { question: question.value }).then(({ draft: made }) => {
        pending = made;
        answer.value = made.value;
        drafting(true);
        say(status, 'Draft ready: accept, edit or reject it.');
      }, (error) => say(status, error.message, true)).finally(() => { draft.disabled = false; });
    });
    reject.addEventListener('click', () => {
      request('POST', '/api/ai-answers/decide', { ...role$(), scope: pending.scope, key: pending.recordKey, action: 'reject' }).then(() => {
        pending = null;
        answer.value = '';
        drafting(false);
        say(status, 'Draft rejected.');
      }, (error) => say(status, error.message, true));
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!answer.value.trim()) return say(status, 'Type an answer first.', true);
      const saving = pending
        // Same approval as any AI answer: accepted as drafted, or edited by the candidate.
        ? request('POST', '/api/ai-answers/decide', {
          ...role$(), scope: pending.scope, key: pending.recordKey,
          ...(answer.value === pending.value ? { action: 'accept' } : { action: 'edit', value: answer.value }),
        })
        : request('POST', '/api/answers/edit', { ...role$(), key: question.value, value: answer.value, create: true });
      saving.then(async () => {
        pending = null;
        drafting(false);
        question.value = answer.value = '';
        await load();
        say(status, 'Answer saved to your profile.');
      }, (error) => say(status, error.message, true));
    });
    return form;
  }

  async function load() {
    const data = await request('GET', `/api/applications/${appId}/assist`);
    role = data.role;
    const { application, board } = data;
    const applied = el('button', { type: 'button', id: 'assist-applied', text: 'I applied' });
    applied.addEventListener('click', () => void hooks.onApplied());
    const intro = el('p', { class: 'note', id: 'assist-intro',
      text: `Apply on ${board.label} yourself, in your own browser. Copy each answer below into its form. Nothing here opens, reads or fills ${board.label}.` });
    jobForm(application);
    fields.replaceChildren(intro,
      ...assistGroups(data.fields).map(({ group, label, fields: items }) => el('section', { class: 'assist-group', 'data-group': group },
        el('h4', { text: label }), el('ul', { role: 'list' }, ...items.map((field) => fieldRow(field, data.fields.indexOf(field), status))))),
      questionForm(),
      ...(hooks.open ? [el('p', { class: 'buttons' }, applied, el('span', { class: 'note', text: ' once you have sent it on the board.' }))] : []));
  }

  load().catch((error) => say(status, error.message, true));
  return node;
}
