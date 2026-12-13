// The profile changes proposed by `apply import linkedin` (the candidate's own LinkedIn data export). Nothing here is
// applied until the candidate accepts it; name and contact changes start unticked.
import { el, request, say } from './api.js';

const OFF_BY_DEFAULT = new Set(['person', 'contact', 'location']);

/** @param {{ role?: () => string | undefined, onApplied: () => void }} hooks */
export function importPanel(hooks) {
  const node = el('section', { id: 'linkedin-import', 'aria-labelledby': 'linkedin-import-title', hidden: true });
  const result = el('p', { id: 'import-result', role: 'status' });

  function render(proposal) {
    node.hidden = !proposal && !result.textContent;
    if (!proposal) {
      node.replaceChildren(result);
      return;
    }
    const { applications } = proposal;
    const list = el('ul', { class: 'changes' });
    for (const change of proposal.changes) {
      const box = el('input', { type: 'checkbox', id: `change-${change.id}`, 'data-change': change.id });
      box.checked = !OFF_BY_DEFAULT.has(change.section);
      list.append(el('li', {}, box, el('label', { for: box.id, text: change.label })));
    }
    const decide = (action) => () => {
      const ids = [...list.querySelectorAll('input:checked')].map((box) => box.getAttribute('data-change'));
      request('POST', `/api/import/linkedin/${action}`, { ids, ...(hooks.role?.() && { role: hooks.role() }) }).then((done) => {
        const skipped = done.stale?.length ? `; ${done.stale.length} skipped because the profile changed since` : '';
        say(result, action === 'accept' ? `Applied ${done.applied.length} change(s)${skipped}.` : `Dismissed ${ids.length} change(s).`);
        render(done.proposal);
        if (action === 'accept') hooks.onApplied();
      }, (error) => say(result, error.message, true));
    };
    const accept = el('button', { type: 'button', id: 'accept-import', text: 'Accept selected' });
    const dismiss = el('button', { type: 'button', id: 'dismiss-import', text: 'Dismiss selected' });
    accept.addEventListener('click', decide('accept'));
    dismiss.addEventListener('click', decide('dismiss'));
    node.replaceChildren(
      el('h2', { id: 'linkedin-import-title', text: 'Proposed from your LinkedIn export' }),
      el('p', { text: `${applications.added} applied job(s) were added to the board as applied elsewhere (${applications.duplicates} already tracked). These profile changes wait for your decision:` }),
      list, el('div', { class: 'toolbar' }, accept, dismiss), result,
    );
  }

  return {
    node,
    load: () => request('GET', '/api/import/linkedin').then(({ proposal }) => render(proposal), () => { node.hidden = true; }),
  };
}
