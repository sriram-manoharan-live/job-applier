// AI-drafted answers to an application's pending questions (R46). "Draft answers" shows what would be sent and what it
// would cost, drafts only after the candidate confirms, and shows each draft with the quotes it rests on. Nothing is
// filled or saved until the candidate accepts or edits a draft; a rejected draft is dropped.
import { el, request, say } from './api.js';

const SOURCE_NAMES = { profile: 'your profile', answers: 'your saved answers', resume: 'your resume', linkedin: 'your LinkedIn export' };

const shown = (value) => Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '');
const money = (usd) => `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;

/**
 * The draft controls for a pending-questions form. `inputs[i]` is the input for `questions[i]`, with `read()` and
 * `write(value)`; each draft's block goes in `slots[i]`.
 */
export function draftPanel(appId, questions, inputs, slots) {
  const status = el('p', { id: 'drafts-result', role: 'status' });
  const start = el('button', { type: 'button', id: 'draft-answers', text: 'Draft answers' });
  const estimateBox = el('div', { id: 'draft-estimate', hidden: true });
  const panel = el('div', { class: 'drafts' }, start, estimateBox, status);

  const decide = async (index, action, value) => {
    const question = questions[index];
    const { draft } = await request('POST', `/api/applications/${appId}/drafts/decide`, { key: question.key, action, ...(value !== undefined && { value }) });
    if (draft.value !== undefined) inputs[index].write(draft.value);
    render(index, draft);
  };

  function render(index, draft) {
    const slot = slots[index];
    slot.replaceChildren();
    if (!draft) return;
    slot.setAttribute('data-status', draft.status);
    const note = el('p', { class: 'draft-note' });
    const fail = (error) => say(note, error.message, true);
    if (draft.status === 'accepted' || draft.status === 'edited') {
      slot.append(el('p', { class: 'draft-approved', text: draft.status === 'accepted' ? 'AI draft accepted and saved to your answers.' : 'Your answer is saved to your answers.' }));
      return;
    }
    if (draft.status === 'rejected') {
      slot.append(el('p', { class: 'draft-rejected', text: 'Draft rejected: type your own answer above.' }));
      return;
    }
    if (draft.status !== 'drafted') {
      const use = el('button', { type: 'button', class: 'draft-use', text: 'Save my answer' });
      use.addEventListener('click', () => {
        const value = inputs[index].read();
        if (value === undefined) { say(note, 'Type your answer above first.', true); return; }
        decide(index, 'edit', value).catch(fail);
      });
      slot.append(el('p', { class: 'draft-needs-you', text: draft.reason }), use, note);
      return;
    }
    const quotes = el('ul', { class: 'draft-sources' }, ...draft.sources.map(({ kind, quote }) => el('li', { text: `From ${SOURCE_NAMES[kind] ?? kind}: “${quote}”` })));
    const accept = el('button', { type: 'button', class: 'draft-accept', text: 'Accept' });
    const edit = el('button', { type: 'button', class: 'draft-edit', text: 'Edit' });
    const reject = el('button', { type: 'button', class: 'draft-reject', text: 'Reject' });
    accept.addEventListener('click', () => { decide(index, 'accept').catch(fail); });
    reject.addEventListener('click', () => { decide(index, 'reject').catch(fail); });
    // Edit puts the draft in the field to change; "Save my answer" then saves what the field holds.
    edit.addEventListener('click', () => {
      inputs[index].write(draft.answer);
      const save = el('button', { type: 'button', class: 'draft-save-edit', text: 'Save my answer' });
      save.addEventListener('click', () => {
        const value = inputs[index].read();
        if (value === undefined) { say(note, 'Type your answer above first.', true); return; }
        decide(index, 'edit', value).catch(fail);
      });
      edit.replaceWith(save);
    });
    slot.append(
      el('p', { class: 'draft-answer', text: `AI draft (${draft.confidence} confidence): ${shown(draft.answer)}` }),
      quotes,
      ...(draft.reason ? [el('p', { class: 'draft-why', text: draft.reason })] : []),
      el('div', { class: 'draft-actions' }, accept, edit, reject),
      note,
    );
  }

  const show = (drafts) => {
    questions.forEach((question, index) => render(index, drafts.find(({ key }) => key === question.key)));
  };

  start.addEventListener('click', () => {
    say(status, 'Working out what drafting would cost…');
    request('GET', `/api/applications/${appId}/drafts/estimate`).then((estimate) => {
      const cost = estimate.billed ? `about ${money(estimate.usd)} (cap ${money(estimate.capUsd)})` : 'billed to your Claude plan';
      const what = estimate.questions
        ? `${estimate.questions} question(s) and your ${estimate.sources.join(', ')} go to ${estimate.provider}: ${estimate.inputTokens.toLocaleString()} input and ${estimate.outputTokens.toLocaleString()} output tokens, ${cost}.`
        : 'No question needs the model.';
      const send = el('button', { type: 'button', id: 'draft-send', text: estimate.questions ? 'Send and draft' : 'Continue' });
      estimateBox.replaceChildren(
        el('p', { id: 'draft-estimate-text', text: `${what}${estimate.neverDraft ? ` ${estimate.neverDraft} question(s) are yours to answer and are not sent.` : ''}` }),
        send,
      );
      estimateBox.hidden = false;
      say(status, '');
      send.addEventListener('click', () => {
        send.disabled = true;
        say(status, 'Drafting…');
        request('POST', `/api/applications/${appId}/drafts`, { confirm: true }).then(({ drafts, stats }) => {
          estimateBox.hidden = true;
          show(drafts);
          say(status, `Drafted ${stats.drafted}; ${stats.needsCandidate} need you; ${stats.neverDraft} are yours to answer. Review each draft below.`);
        }).catch((error) => { send.disabled = false; say(status, error.message, true); });
      });
    }).catch((error) => say(status, error.message, true));
  });

  // Drafts from an earlier batch (or the terminal) show at once.
  request('GET', `/api/applications/${appId}/drafts`).then(({ drafts }) => show(drafts)).catch(() => undefined);
  return panel;
}
