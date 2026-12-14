// R56: the AI answers saved to a role (by the setup wizard, or live during an application), for the candidate's bulk
// review: accept, edit or reject each, or accept all shown. A real submit waits until every AI answer it uses is
// reviewed. Also the drafted role profile, to use or discard. Text only (textContent), so nothing from a page runs here.
import { el, request, say, withRole } from './api.js';

const SOURCE_NAMES = { profile: 'your profile', answers: 'your saved answers', resume: 'your resume', linkedin: 'your LinkedIn export' };
const shown = (value) => Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;

/** An input for the field the question was asked in. */
function editor(item, id) {
  const { type, options = [] } = item.question;
  if (options.length && (type === 'multiselect' || type === 'checkbox')) {
    const select = el('select', { id, multiple: true, 'aria-label': 'Your answer' }, ...options.map((option) => el('option', { value: option, text: option })));
    for (const option of select.options) option.selected = Array.isArray(item.value) && item.value.includes(option.value);
    return { control: select, read: () => [...select.selectedOptions].map((option) => option.value) };
  }
  if (options.length) {
    const select = el('select', { id, 'aria-label': 'Your answer' }, ...options.map((option) => el('option', { value: option, text: option })));
    select.value = String(item.value);
    return { control: select, read: () => select.value };
  }
  if (type === 'checkbox') {
    const select = el('select', { id, 'aria-label': 'Your answer' }, el('option', { value: 'yes', text: 'Yes' }), el('option', { value: 'no', text: 'No' }));
    select.value = item.value === true ? 'yes' : 'no';
    return { control: select, read: () => select.value };
  }
  const text = el('textarea', { id, rows: '3', 'aria-label': 'Your answer' });
  text.value = String(item.value);
  return { control: text, read: () => text.value };
}

/** @param {{ role: () => string }} hooks */
export function aiReviewPanel(hooks) {
  const status = el('p', { id: 'ai-review-status', role: 'status' });
  const list = el('ul', { id: 'ai-review-list' });
  const draft = el('div', { id: 'ai-profile-draft' });
  const onlyOpen = el('input', { id: 'ai-review-open', type: 'checkbox', checked: true });
  const acceptAll = el('button', { type: 'button', id: 'ai-accept-all', text: 'Accept all shown' });
  const node = el('section', { id: 'ai-review', 'aria-label': 'AI answers' },
    el('h3', { text: 'AI answers' }),
    el('p', { class: 'note', text: 'Written by Claude from your own resume, LinkedIn export and profile. Filled in dry runs; a real submit waits until you accept or edit the ones it uses.' }),
    el('label', { for: 'ai-review-open' }, onlyOpen, ' Only answers not reviewed yet'), acceptAll, draft, status, list);
  let items = [];
  const body = (extra) => ({ ...extra, ...(hooks.role() && { role: hooks.role() }) });

  async function decide(item, action, value) {
    try {
      ({ items } = await request('POST', '/api/ai-answers/decide', body({ scope: item.scope, key: item.key, action, ...(value !== undefined && { value }) })));
      render();
      say(status, action === 'reject' ? 'Answer removed: the question will be asked next time.' : 'Answer reviewed.');
    } catch (error) {
      say(status, error.message, true);
    }
  }

  function row(item, index) {
    const li = el('li', { class: `ai-answer${item.reviewed ? ' reviewed' : ''}`, 'data-key': item.key });
    li.append(
      el('strong', { class: 'question', text: item.question.label }),
      ...(item.company ? [el('span', { class: 'company', text: `For ${item.company} only` })] : []),
      el('span', { class: 'value', text: shown(item.value) }),
      el('span', { class: 'badge', text: item.reviewed ? 'Reviewed' : `AI · ${item.via === 'setup' ? 'setup' : 'live'} · not reviewed` }),
      el('ul', { class: 'quotes' }, ...item.sources.map(({ kind, quote }) => el('li', { text: `From ${SOURCE_NAMES[kind]}: “${quote}”` }))),
    );
    if (!item.reviewed) {
      const accept = el('button', { type: 'button', class: 'accept', text: 'Accept' });
      accept.addEventListener('click', () => void decide(item, 'accept'));
      li.append(accept);
    }
    const edit = el('button', { type: 'button', class: 'edit', text: 'Edit' });
    const reject = el('button', { type: 'button', class: 'reject', text: 'Reject' });
    reject.addEventListener('click', () => void decide(item, 'reject'));
    edit.addEventListener('click', () => {
      const field = editor(item, `ai-edit-${index}`);
      const form = el('form', { class: 'inline edit-form' }, field.control, el('button', { type: 'submit', text: 'Save' }));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void decide(item, 'edit', field.read());
      });
      li.append(form);
      field.control.focus();
    });
    li.append(edit, reject);
    return li;
  }

  function render() {
    const visible = items.filter((item) => !onlyOpen.checked || !item.reviewed);
    list.replaceChildren(...visible.map(row));
    if (!visible.length) list.append(el('li', { class: 'empty', text: onlyOpen.checked ? 'No AI answers wait for review.' : 'No AI answers saved for this role.' }));
    acceptAll.disabled = !visible.some((item) => !item.reviewed);
  }

  function renderDraft(profileDraft) {
    if (!profileDraft) {
      draft.replaceChildren();
      return;
    }
    const decideDraft = (action) => request('POST', '/api/ai-answers/profile', body({ action })).then(() => {
      renderDraft(null);
      say(status, action === 'accept' ? 'The role profile was updated.' : 'The drafted profile was discarded.');
    }, (error) => say(status, error.message, true));
    const use = el('button', { type: 'button', id: 'ai-profile-accept', text: 'Use for this role' });
    const discard = el('button', { type: 'button', id: 'ai-profile-reject', text: 'Discard' });
    use.addEventListener('click', () => void decideDraft('accept'));
    discard.addEventListener('click', () => void decideDraft('reject'));
    draft.replaceChildren(el('h4', { text: 'Drafted role profile' }),
      ...(profileDraft.headline ? [el('p', { class: 'headline', text: `Headline: ${profileDraft.headline}` })] : []),
      ...(profileDraft.summary ? [el('p', { class: 'summary', text: `Summary: ${profileDraft.summary}` })] : []),
      ...(profileDraft.skills.length ? [el('p', { class: 'skills', text: `Skills: ${profileDraft.skills.join(', ')}` })] : []),
      use, discard);
  }

  onlyOpen.addEventListener('change', render);
  acceptAll.addEventListener('click', () => {
    request('POST', '/api/ai-answers/accept-all', body({})).then((result) => {
      ({ items } = result);
      render();
      say(status, `Accepted ${result.accepted} answer(s).`);
    }, (error) => say(status, error.message, true));
  });

  return {
    node,
    async load() {
      try {
        const result = await request('GET', withRole('/api/ai-answers', hooks.role()));
        ({ items } = result);
        render();
        renderDraft(result.profileDraft);
      } catch (error) {
        say(status, error.message, true);
      }
    },
  };
}
