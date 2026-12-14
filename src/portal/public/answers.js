// The answers bank: saved answers by normalized question key, with search, edit (and rename), delete, and the
// applications that asked each question.
import { aiReviewPanel } from './ai-review.js';
import { el, request, rolePicker, say, withRole } from './api.js';

const display = (value) => Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;

/** An input for a value of the same kind as the saved one. */
function valueInput(value, id) {
  if (typeof value === 'boolean') {
    const select = el('select', { id, 'aria-label': 'Answer' }, el('option', { value: 'true', text: 'Yes' }), el('option', { value: 'false', text: 'No' }));
    select.value = String(value);
    return { control: select, read: () => select.value === 'true' };
  }
  if (Array.isArray(value)) {
    const area = el('textarea', { id, rows: '3', 'aria-label': 'Answer, one choice per line' });
    area.value = value.join('\n');
    return { control: area, read: () => area.value.split('\n').map((line) => line.trim()).filter(Boolean) };
  }
  // A textarea keeps the line breaks of a long-form answer; a single-line input would strip them.
  const text = el('textarea', { id, rows: '3', 'aria-label': 'Answer' });
  text.value = value;
  return { control: text, read: () => text.value };
}

/** @param {HTMLElement} root @param {{ onOpen: (appId: string) => void }} hooks */
export function answersBank(root, hooks) {
  let answers = {};
  let usedBy = {};
  /** With role profiles: which layer holds each answer, the role's own or the shared base (R55). */
  let scopes = {};
  /** Answers approved from AI drafts (R46): labelled so the candidate knows where they came from. */
  let approved = [];
  const picker = rolePicker('answers-role', 'Role profile', () => void load());
  const search = el('input', { id: 'answers-search', type: 'search', placeholder: 'Find a question or answer', 'aria-label': 'Find in answers' });
  const status = el('p', { id: 'answers-status', role: 'status' });
  const list = el('ul', { id: 'answers-list' });
  const newKey = el('input', { id: 'new-answer-key', type: 'text', placeholder: 'Question', 'aria-label': 'New question', autocomplete: 'off' });
  const newValue = el('input', { id: 'new-answer-value', type: 'text', placeholder: 'Answer', 'aria-label': 'New answer', autocomplete: 'off' });
  const add = el('form', { id: 'add-answer', class: 'inline' }, newKey, newValue, el('button', { type: 'submit', text: 'Add answer' }));
  const ai = aiReviewPanel({ role: () => picker.value });
  root.replaceChildren(picker.node, ai.node, search, add, status, list);
  /** The request body with the chosen role, when role profiles are in use. */
  const withPicked = (body) => ({ ...body, ...(picker.value && { role: picker.value }) });

  async function edit(body, done) {
    try {
      await request('POST', '/api/answers/edit', withPicked(body));
      done();
      await load();
      say(status, 'Answer saved.');
    } catch (error) {
      say(status, error.message, true);
    }
  }

  function row(key, value) {
    const item = el('li', { class: 'answer', 'data-key': key });
    const users = Object.hasOwn(usedBy, key) ? usedBy[key] : [];
    const used = el('p', { class: 'used-by' }, users.length ? 'Asked by: ' : 'Not asked by any stored application');
    users.forEach((user, index) => {
      const open = el('button', { type: 'button', class: 'link', text: `${user.company}${user.title ? ` · ${user.title}` : ''} (${user.status})` });
      open.addEventListener('click', () => hooks.onOpen(user.appId));
      used.append(...(index ? [', '] : []), open);
    });
    const editButton = el('button', { type: 'button', class: 'edit', text: 'Edit' });
    const remove = el('button', { type: 'button', class: 'delete', text: 'Delete' });
    item.append(el('strong', { class: 'key', text: key }), el('span', { class: 'value', text: display(value) }), editButton, remove);
    if (approved.includes(key)) item.append(el('span', { class: 'ai-approved', text: 'AI draft, approved by you' }));
    if (Object.hasOwn(scopes, key)) {
      item.append(el('span', { class: 'scope', text: scopes[key] === 'base' ? 'Shared by every role' : 'This role only' }));
      const others = picker.others();
      if (others.length) {
        const target = el('select', { class: 'copy-to', 'aria-label': `Copy "${key}" to role` },
          ...others.map(({ slug, title }) => el('option', { value: slug, text: title })));
        const copy = el('button', { type: 'button', class: 'copy', text: 'Copy to role' });
        copy.addEventListener('click', () => {
          request('POST', '/api/answers/copy', { key, from: picker.value, to: target.value })
            .then(() => say(status, `Answer copied to ${target.value}.`), (error) => say(status, error.message, true));
        });
        item.append(target, copy);
      }
    }
    item.append(used);

    remove.addEventListener('click', () => {
      request('POST', '/api/answers/remove', withPicked({ key })).then(async () => {
        await load();
        say(status, 'Answer deleted.');
      }, (error) => say(status, error.message, true));
    });
    editButton.addEventListener('click', () => {
      const keyInput = el('input', { type: 'text', class: 'edit-key', 'aria-label': 'Question', autocomplete: 'off' });
      keyInput.value = key;
      const valueField = valueInput(value, `edit-value-${list.children.length}`);
      const form = el('form', { class: 'inline edit-form' }, keyInput, valueField.control, el('button', { type: 'submit', text: 'Save' }));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void edit({ key: keyInput.value, previousKey: key, value: valueField.read() }, () => undefined);
      });
      item.replaceChildren(form);
      keyInput.focus();
    });
    return item;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const keys = Object.keys(answers).sort().filter((key) =>
      !query || key.includes(query) || String(display(answers[key])).toLowerCase().includes(query));
    list.replaceChildren(...keys.map((key) => row(key, answers[key])));
    if (!keys.length) list.append(el('li', { class: 'empty', text: query ? 'No answer matches.' : 'No saved answers yet.' }));
  }

  async function load() {
    try {
      await picker.load();
      const bank = await request('GET', withRole('/api/answers', picker.value));
      ({ answers, usedBy, scopes = {} } = bank);
      approved = bank['ai-draft-approved'] ?? [];
      render();
      await ai.load();
    } catch (error) {
      say(status, error.message, true);
    }
  }

  search.addEventListener('input', render);
  add.addEventListener('submit', (event) => {
    event.preventDefault();
    void edit({ key: newKey.value, value: newValue.value, create: true }, () => {
      newKey.value = '';
      newValue.value = '';
    });
  });

  return { load };
}
