// Applications: the tracked list, and for one application its pending questions (answered here, saved to the
// answers bank), Resume, Re-fill after a profile change, and the live status of the one job that may run (R19).
import { el, request, say } from './api.js';

const POLL_MS = 1000;
const OPEN = ['draft', 'needs-input', 'blocked', 'at-review'];

/** One input per pending question, by its type; `read()` gives the answer, or undefined when left empty. */
function questionInput(question, index) {
  const id = `question-${index}`;
  const label = el('label', { for: id, text: `${question.label}${question.required ? ' *' : ''}` });
  const options = question.options ?? [];
  let control;
  let read;
  if (options.length && (question.type === 'multiselect' || question.type === 'checkbox')) {
    control = el('fieldset', { id, class: 'choices' }, el('legend', { text: question.label }));
    const boxes = options.map((option, n) => {
      const box = el('input', { type: 'checkbox', id: `${id}-${n}`, value: option });
      control.append(el('div', { class: 'field check' }, el('label', { for: `${id}-${n}`, text: option }), box));
      return box;
    });
    read = () => {
      const chosen = boxes.filter((box) => box.checked).map((box) => box.value);
      return chosen.length ? chosen : undefined;
    };
    return { node: control, read };
  }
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
  read = () => control.value.trim() ? control.value : undefined;
  return { node: el('div', { class: 'field' }, label, control), read };
}

/** @param {HTMLElement} root */
export function applicationsView(root) {
  const summary = el('p', { id: 'summary', 'aria-live': 'polite', text: 'Loading…' });
  const list = el('ul', { id: 'applications' });
  const detail = el('section', { id: 'application-detail', 'aria-live': 'polite' });
  const job = el('p', { id: 'job-status', role: 'status' });
  root.replaceChildren(summary, job, list, detail);
  let selected;
  let polling = false;

  function describeJob(current) {
    if (!current) return '';
    const what = current.kind === 'refill' ? 'Re-fill' : 'Resume';
    if (current.state === 'running') return `${what} running for ${current.appId.slice(0, 8)}…`;
    return `${what} finished for ${current.appId.slice(0, 8)}: ${current.status ?? `exit code ${current.exitCode}`}`;
  }

  /** Follows the running job until it ends, then shows where the application now stands. */
  async function follow() {
    if (polling) return;
    polling = true;
    try {
      for (;;) {
        const { job: current } = await request('GET', '/api/jobs/current');
        say(job, describeJob(current));
        if (!current || current.state !== 'running') break;
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } catch (error) {
      say(job, error.message, true);
    } finally {
      polling = false;
    }
    await load();
  }

  async function start(path, body) {
    await request('POST', path, body);
    await follow();
  }

  function questionsForm(appId, questions) {
    const inputs = questions.map(questionInput);
    const status = el('p', { id: 'answers-result', role: 'status' });
    const save = el('button', { type: 'button', id: 'save-answers', text: 'Save answers' });
    const resume = el('button', { type: 'submit', id: 'resume', text: 'Save answers and resume' });
    const form = el('form', { id: 'pending-questions' }, el('h3', { text: 'Pending questions' }), ...inputs.map(({ node }) => node), save, resume, status);
    const answers = () => Object.fromEntries(questions
      .map((question, index) => [question.key, inputs[index].read()])
      .filter(([, value]) => value !== undefined));
    const saveAnswers = async () => {
      const given = answers();
      if (!Object.keys(given).length) return;
      await request('POST', `/api/applications/${appId}/answers`, { answers: given });
      say(status, 'Answers saved to the answers bank.');
    };
    save.addEventListener('click', () => { saveAnswers().catch((error) => say(status, error.message, true)); });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      saveAnswers().then(() => start(`/api/applications/${appId}/resume`)).catch((error) => say(status, error.message, true));
    });
    return form;
  }

  async function open(appId) {
    selected = appId;
    let data;
    try {
      data = await request('GET', `/api/applications/${appId}`);
    } catch (error) {
      detail.replaceChildren(el('p', { class: 'error', text: error.message }));
      return;
    }
    const { application, progress, profileChanged } = data;
    const children = [
      el('h2', { text: `${application.company}${application.title ? ` · ${application.title}` : ''}` }),
      el('p', { id: 'detail-status', text: `Status: ${application.status}${progress ? ` · step ${progress.currentStep}` : ''}` }),
    ];
    if (profileChanged) {
      const refill = el('button', { type: 'button', id: 'refill', text: 'Re-fill from the current profile' });
      refill.addEventListener('click', () => { start(`/api/applications/${application.appId}/refill`).catch((error) => say(job, error.message, true)); });
      children.push(el('p', { class: 'flag', text: 'Profile changed since fill. ' }, refill));
    }
    // Filled from an older profile, a resume would be refused: the re-fill above is the way on.
    if (!profileChanged && progress && !progress.finished && OPEN.includes(application.status)) {
      if (progress.pendingQuestions.length) {
        children.push(questionsForm(application.appId, progress.pendingQuestions));
      } else if (application.status === 'needs-input') {
        const resume = el('button', { type: 'button', id: 'resume', text: 'Resume' });
        resume.addEventListener('click', () => { start(`/api/applications/${application.appId}/resume`).catch((error) => say(job, error.message, true)); });
        children.push(resume);
      }
    }
    detail.replaceChildren(...children);
  }

  async function load() {
    try {
      const { applications } = await request('GET', '/api/applications');
      summary.textContent = `${applications.length} tracked application${applications.length === 1 ? '' : 's'}`;
      list.replaceChildren(...applications.map((entry) => {
        const button = el('button', { type: 'button', class: 'link', 'data-app': entry.appId, text: `${entry.company} · ${entry.title ?? 'untitled'} · ${entry.status}` });
        button.addEventListener('click', () => { void open(entry.appId); });
        const item = el('li', {}, button);
        if (entry.profileChanged) item.append(el('span', { class: 'badge', text: 'profile changed since fill' }));
        return item;
      }));
      if (selected) await open(selected);
    } catch (error) {
      say(summary, error.message, true);
    }
  }

  return { load, open, follow };
}
