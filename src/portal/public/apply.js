// The Apply page (R55): a job URL, the role profile to fill it with (pre-selected to the default role) and how to run
// it: Dry run (default) or Real application (SRI-127). Starting runs `apply <url> --role <role>` in the background:
// the run fills the application and stops at review. It never submits; a submit still needs the candidate's own
// confirmation for that application. A dummy profile cannot make a real application: the choice is disabled and
// the server forces a dry run anyway.
import { el, request, rolePicker, say, withRole } from './api.js';
import { applyBlockReason } from './profile-form.js';
import { sayError } from './running.js';

/**
 * @param {HTMLElement} root
 * @param {{ liveAnswers?: boolean, onStarted: (job: { id: string, appId: string | null, mode?: string }) => void }} hooks
 */
export function applyPage(root, hooks) {
  const url = el('input', { id: 'apply-url', name: 'url', type: 'url', autocomplete: 'off', 'aria-required': 'true' });
  const picker = rolePicker('apply-role', 'Role profile', () => void refresh());
  const start = el('button', { type: 'submit', id: 'apply-start', text: 'Start dry run' });
  const radio = (value, id, label, detail) => el('div', { class: 'field choice' },
    el('input', { type: 'radio', name: 'mode', id, value, ...(value === 'dry-run' && { checked: true }) }),
    el('label', { for: id, text: label }), el('span', { class: 'note', id: `${id}-detail`, text: detail }));
  const dry = radio('dry-run', 'apply-mode-dry', 'Dry run',
    'Fills the application and stops at review. Never submits and never creates accounts.');
  const real = radio('live', 'apply-mode-real', 'Real application',
    'Fills and stops at review. Nothing is sent until you confirm that application: Submit in the window, or `apply submit` with the company name and job ID retyped.');
  const reason = el('p', { class: 'note', id: 'apply-mode-reason', role: 'status' });
  const modeField = el('fieldset', { id: 'apply-mode', class: 'mode-choice' }, el('legend', { text: 'How to run' }), dry, real, reason);
  const dryInput = dry.querySelector('input');
  const realInput = real.querySelector('input');
  const chosen = () => realInput.checked ? 'live' : 'dry-run';
  const label = () => { start.textContent = realInput.checked ? 'Start real application' : 'Start dry run'; };
  modeField.addEventListener('change', label);
  const status = el('p', { id: 'apply-status', role: 'status' });
  // The Apply page waits for a complete profile (R55 onboarding); the server refuses too.
  const blocked = el('p', { id: 'apply-blocked', class: 'notice', role: 'status', hidden: true });
  let blockedReason = null;
  // R56: questions the role's answers do not cover are answered by Claude from your own sources and saved to the role.
  const ai = el('input', { id: 'apply-ai', type: 'checkbox', ...(hooks.liveAnswers && { checked: true }) });
  const aiField = el('div', { class: 'field checkbox' }, ai,
    el('label', { for: 'apply-ai', text: 'Answer unknown questions with AI (saved to the role for review)' }));
  /** Real application needs a real profile: ask the server for the chosen role, and disable it with the reason. */
  async function refresh() {
    blockedReason = applyBlockReason(await request('GET', withRole('/api/onboarding', picker.value)));
    blocked.hidden = !blockedReason;
    blocked.textContent = blockedReason ?? '';
    start.disabled = blockedReason !== null;
    if (!blockedReason) await refreshMode();
  }
  async function refreshMode() {
    const query = picker.value ? `?role=${encodeURIComponent(picker.value)}` : '';
    const { realAllowed, reason: why } = await request('GET', `/api/apply/mode${query}`).catch(() => ({ realAllowed: false, reason: 'Could not check the profile, so only a dry run is possible.' }));
    realInput.disabled = !realAllowed;
    if (!realAllowed) dryInput.checked = true;
    reason.textContent = realAllowed ? '' : why;
    label();
  }

  const form = el('form', { id: 'apply-form', novalidate: true },
    el('div', { class: 'field' }, el('label', { for: 'apply-url', text: 'Job URL' }), url), picker.node, modeField, aiField, start);
  root.replaceChildren(el('h2', { text: 'Apply to a job' }), blocked, form, status);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    start.disabled = true;
    say(status, 'Starting…');
    const role = picker.value;
    // Only a choice that differs from config.json's llm.liveAnswers is sent: otherwise the config decides.
    const choice = ai.checked === (hooks.liveAnswers === true) ? {} : { ai: ai.checked };
    request('POST', '/api/apply', { url: url.value, mode: chosen(), ...choice, ...(role && { role }) }).then(({ job }) => {
      const kind = job.mode === 'live' ? 'real application' : 'dry run';
      const how = role ? ` with the ${role} role profile` : '';
      // SRI-126: several run at once; over the limit (or behind a run on the same site) a run waits its turn.
      say(status, job.state === 'queued'
        ? `Queued a ${kind}${how} (#${job.position}): it starts when it can. See Running now; it stops at review.`
        : `Started a ${kind}${how}. Follow it in Running now; it stops at review.`);
      hooks.onStarted(job);
    }, (error) => sayError(status, error)).finally(() => { start.disabled = blockedReason !== null; });
  });

  return {
    load: () => picker.load().then(refresh).catch((error) => say(status, error.message, true)),
  };
}
