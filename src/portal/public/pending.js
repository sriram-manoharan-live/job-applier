// An application's pending questions (answered here, saved to the answers bank), the Re-fill control shown after a
// profile change, and the live status of a run started from this page (several may run at once, SRI-126).
import { el, request, say } from './api.js';
import { draftPanel } from './drafts.js';
import { sayError } from './running.js';

const POLL_MS = 1000;

/**
 * One input per pending question, by its type; `read()` gives the answer, or undefined when left empty, and
 * `write(value)` puts an approved draft in it.
 */
function questionInput(question, index) {
  const id = `question-${index}`;
  const label = el('label', { for: id, text: `${question.label}${question.required ? ' *' : ''}` });
  const options = question.options ?? [];
  if (options.length && (question.type === 'multiselect' || question.type === 'checkbox')) {
    const control = el('fieldset', { id, class: 'choices' }, el('legend', { text: question.label }));
    const boxes = options.map((option, n) => {
      const box = el('input', { type: 'checkbox', id: `${id}-${n}`, value: option });
      control.append(el('div', { class: 'field check' }, el('label', { for: `${id}-${n}`, text: option }), box));
      return box;
    });
    const read = () => {
      const chosen = boxes.filter((box) => box.checked).map((box) => box.value);
      return chosen.length ? chosen : undefined;
    };
    const write = (value) => {
      const wanted = Array.isArray(value) ? value : [value];
      for (const box of boxes) box.checked = wanted.includes(box.value);
    };
    return { node: control, read, write };
  }
  let control;
  if (options.length) {
    control = el('select', { id }, el('option', { value: '', text: 'Choose…' }), ...options.map((option) => el('option', { value: option, text: option })));
  } else if (question.type === 'checkbox') {
    control = el('select', { id }, el('option', { value: '', text: 'Choose…' }), el('option', { value: 'yes', text: 'Yes' }), el('option', { value: 'no', text: 'No' }));
  } else if (question.type === 'textarea') {
    control = el('textarea', { id, rows: '3' });
  } else {
    control = el('input', { id, type: question.type === 'date' ? 'date' : 'text', autocomplete: 'off' });
    if (question.type === 'file') control.setAttribute('placeholder', 'Absolute path to the file');
  }
  const read = () => (control.value.trim() ? control.value : undefined);
  const write = (value) => {
    control.value = typeof value === 'boolean' ? (value ? 'yes' : 'no') : Array.isArray(value) ? value.join(', ') : String(value);
  };
  return { node: el('div', { class: 'field' }, label, control), read, write };
}

/**
 * The form that answers an application's pending questions. "Save answers" stores them in the answers bank;
 * "Save answers and resume" does that and then calls `resume()`.
 */
export function questionsForm(appId, questions, resume) {
  const inputs = questions.map(questionInput);
  // Each question's AI draft, if any, shows under its input (R46).
  const slots = questions.map((question, index) => el('div', { class: 'draft', id: `draft-${index}` }));
  const status = el('p', { id: 'answers-result', role: 'status' });
  const save = el('button', { type: 'button', id: 'save-answers', text: 'Save answers' });
  const saveAndResume = el('button', { type: 'submit', id: 'answers-resume', text: 'Save answers and resume' });
  const form = el('form', { id: 'pending-questions' },
    draftPanel(appId, questions, inputs, slots),
    ...inputs.flatMap(({ node }, index) => [node, slots[index]]), save, saveAndResume, status);
  const saveAnswers = async () => {
    const given = Object.fromEntries(questions
      .map((question, index) => [question.key, inputs[index].read()])
      .filter(([, value]) => value !== undefined));
    if (!Object.keys(given).length) return;
    await request('POST', `/api/applications/${appId}/answers`, { answers: given });
    say(status, 'Answers saved to the answers bank.');
  };
  save.addEventListener('click', () => { saveAnswers().catch((error) => say(status, error.message, true)); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveAnswers().then(resume).catch((error) => sayError(status, error));
  });
  return form;
}

const JOB_NAMES = { refill: 'Re-fill', apply: 'Application run', resume: 'Resume' };

function describeJob(current) {
  const what = JOB_NAMES[current.kind] ?? 'Resume';
  // A new application has no ID until its run names it.
  const which = current.appId ? current.appId.slice(0, 8) : 'the new application';
  if (current.state === 'queued') return `${what} queued for ${which} (#${current.position}): it starts when it can; see Running now.`;
  if (current.state === 'running') return `${what} running for ${which}…`;
  if (current.state === 'at-review') return `${what} stopped at review for ${which}: its window is open.`;
  if (current.state === 'cancelled') return `${what} cancelled for ${which}: nothing was submitted.`;
  return `${what} finished for ${which}: ${current.status ?? `exit code ${current.exitCode}`}`;
}

/**
 * Shows a run's status in `node`, polling until it has ended or stopped at review; resolves with the run as it then
 * stands (or null). Without a run, follows the one asked for last, which may have started before the page was opened.
 */
export async function followJob(node, started) {
  try {
    let job = started ?? (await request('GET', '/api/jobs/current')).job;
    for (;;) {
      say(node, job ? describeJob(job) : '');
      if (!job || (job.state !== 'queued' && job.state !== 'running')) return job;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      job = (await request('GET', `/api/jobs/${job.id}`)).run;
    }
  } catch (error) {
    say(node, error.message, true);
    return null;
  }
}

/** Starts the re-fill of an application from the current profile. */
export const refill = (appId) => request('POST', `/api/applications/${appId}/refill`);
