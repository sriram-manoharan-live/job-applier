// The Apply page (R55): a job URL and the role profile to fill it with, pre-selected to the default role. Starting
// it runs `apply <url> --role <role>` in the background: the run fills the application and stops at review. It never
// submits; a submit still needs the candidate's own confirmation for that application.
import { el, request, rolePicker, say } from './api.js';

/**
 * @param {HTMLElement} root
 * @param {{ dryRun: boolean, onStarted: () => void }} hooks
 */
export function applyPage(root, hooks) {
  const url = el('input', { id: 'apply-url', name: 'url', type: 'url', autocomplete: 'off', 'aria-required': 'true' });
  const picker = rolePicker('apply-role', 'Role profile');
  const start = el('button', { type: 'submit', id: 'apply-start', text: hooks.dryRun ? 'Start dry run' : 'Start' });
  const note = el('p', {
    class: 'note',
    text: hooks.dryRun
      ? 'Dry run: the application is filled and stops at review; nothing is submitted.'
      : 'The application is filled and stops at review. Nothing is submitted until you confirm that application.',
  });
  const status = el('p', { id: 'apply-status', role: 'status' });
  const form = el('form', { id: 'apply-form', novalidate: true },
    el('div', { class: 'field' }, el('label', { for: 'apply-url', text: 'Job URL' }), url), picker.node, note, start);
  root.replaceChildren(el('h2', { text: 'Apply to a job' }), form, status);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    start.disabled = true;
    say(status, 'Starting…');
    const role = picker.value;
    request('POST', '/api/apply', { url: url.value, ...(role && { role }) }).then(() => {
      say(status, role ? `Started with the ${role} role profile. Follow it above; it stops at review.` : 'Started. Follow it above; it stops at review.');
      hooks.onStarted();
    }, (error) => say(status, error.message, true)).finally(() => { start.disabled = false; });
  });

  return {
    load: () => picker.load().catch((error) => say(status, error.message, true)),
  };
}
