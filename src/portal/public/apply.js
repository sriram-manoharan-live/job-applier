// The Apply page (R55): a job URL and the role profile to fill it with, pre-selected to the default role. Starting
// it runs `apply <url> --role <role>` in the background: the run fills the application and stops at review. It never
// submits; a submit still needs the candidate's own confirmation for that application.
import { el, request, rolePicker, say, withRole } from './api.js';
import { applyBlockReason } from './profile-form.js';

/**
 * @param {HTMLElement} root
 * @param {{ dryRun: boolean, liveAnswers?: boolean, onStarted: () => void }} hooks
 */
export function applyPage(root, hooks) {
  const url = el('input', { id: 'apply-url', name: 'url', type: 'url', autocomplete: 'off', 'aria-required': 'true' });
  // The Apply page waits for a complete profile (R55 onboarding); the server refuses too.
  const blocked = el('p', { id: 'apply-blocked', class: 'notice', role: 'status', hidden: true });
  let reason = null;
  const check = async () => {
    reason = applyBlockReason(await request('GET', withRole('/api/onboarding', picker.value)));
    blocked.hidden = !reason;
    blocked.textContent = reason ?? '';
    start.disabled = reason !== null;
  };
  const picker = rolePicker('apply-role', 'Role profile', () => void check().catch((error) => say(status, error.message, true)));
  const start = el('button', { type: 'submit', id: 'apply-start', text: hooks.dryRun ? 'Start dry run' : 'Start' });
  const note = el('p', {
    class: 'note',
    text: hooks.dryRun
      ? 'Dry run: the application is filled and stops at review; nothing is submitted.'
      : 'The application is filled and stops at review. Nothing is submitted until you confirm that application.',
  });
  const status = el('p', { id: 'apply-status', role: 'status' });
  // R56: questions the role's answers do not cover are answered by Claude from your own sources and saved to the role.
  const ai = el('input', { id: 'apply-ai', type: 'checkbox', ...(hooks.liveAnswers && { checked: true }) });
  const aiField = el('div', { class: 'field checkbox' }, ai,
    el('label', { for: 'apply-ai', text: 'Answer unknown questions with AI (saved to the role for review)' }));
  const form = el('form', { id: 'apply-form', novalidate: true },
    el('div', { class: 'field' }, el('label', { for: 'apply-url', text: 'Job URL' }), url), picker.node, aiField, note, start);
  root.replaceChildren(el('h2', { text: 'Apply to a job' }), blocked, form, status);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    start.disabled = true;
    say(status, 'Starting…');
    const role = picker.value;
    // Only a choice that differs from config.json's llm.liveAnswers is sent: otherwise the config decides.
    const choice = ai.checked === (hooks.liveAnswers === true) ? {} : { ai: ai.checked };
    request('POST', '/api/apply', { url: url.value, ...choice, ...(role && { role }) }).then(() => {
      say(status, role ? `Started with the ${role} role profile. Follow it above; it stops at review.` : 'Started. Follow it above; it stops at review.');
      hooks.onStarted();
    }, (error) => say(status, error.message, true)).finally(() => { start.disabled = reason !== null; });
  });

  return {
    load: () => picker.load().then(check).catch((error) => say(status, error.message, true)),
  };
}
