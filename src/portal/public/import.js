// The profile changes proposed by `apply import linkedin` (the candidate's own LinkedIn data export) and by reading the
// resume (`apply import resume`, or the button here). Nothing is applied until the candidate accepts it; name, contact
// and location changes start unticked.
import { el, request, say } from './api.js';

const OFF_BY_DEFAULT = new Set(['person', 'contact', 'location']);

const SOURCES = {
  linkedin: { id: 'linkedin-import', title: 'Proposed from your LinkedIn export', accept: 'accept-import', dismiss: 'dismiss-import', result: 'import-result' },
  resume: { id: 'resume-import', title: 'Proposed from your resume', accept: 'accept-resume', dismiss: 'dismiss-resume', result: 'resume-result' },
};

/** One source's proposal: the changes as checkboxes (with the resume's own words under each), Accept and Dismiss. */
function proposalPanel(source, hooks, intro) {
  const names = SOURCES[source];
  const node = el('section', { id: names.id, 'aria-labelledby': `${names.id}-title`, hidden: true });
  const result = el('p', { id: names.result, role: 'status' });

  function render(proposal) {
    node.hidden = !proposal && !result.textContent;
    if (!proposal) {
      node.replaceChildren(result);
      return;
    }
    const list = el('ul', { class: 'changes' });
    for (const change of proposal.changes) {
      const box = el('input', { type: 'checkbox', id: `change-${change.id}`, 'data-change': change.id });
      box.checked = !OFF_BY_DEFAULT.has(change.section);
      list.append(el('li', {}, box, el('label', { for: box.id, text: change.label }), change.quote ? el('q', { class: 'quote', text: change.quote }) : ''));
    }
    const decide = (action) => () => {
      const ids = [...list.querySelectorAll('input:checked')].map((box) => box.getAttribute('data-change'));
      request('POST', `/api/import/${source}/${action}`, { ids, ...(hooks.role?.() && { role: hooks.role() }) }).then((done) => {
        const skipped = done.stale?.length ? `; ${done.stale.length} skipped because the profile changed since` : '';
        say(result, action === 'accept' ? `Applied ${done.applied.length} change(s)${skipped}.` : `Dismissed ${ids.length} change(s).`);
        render(done.proposal);
        if (action === 'accept') hooks.onApplied();
      }, (error) => say(result, error.message, true));
    };
    const accept = el('button', { type: 'button', id: names.accept, text: 'Accept selected' });
    const dismiss = el('button', { type: 'button', id: names.dismiss, text: 'Dismiss selected' });
    accept.addEventListener('click', decide('accept'));
    dismiss.addEventListener('click', decide('dismiss'));
    node.replaceChildren(
      el('h2', { id: `${names.id}-title`, text: names.title }), el('p', { text: intro(proposal) }),
      list, el('div', { class: 'toolbar' }, accept, dismiss), result,
    );
  }

  return { node, render, result };
}

const droppedNote = (dropped = {}) => {
  const count = Object.values(dropped).reduce((sum, n) => sum + n, 0);
  return count ? ` ${count} value(s) were left out because your resume's own text does not back them.` : '';
};

/** @param {{ role?: () => string | undefined, onApplied: () => void }} hooks */
export function importPanel(hooks) {
  const linkedin = proposalPanel('linkedin', hooks, ({ applications }) =>
    `${applications?.added ?? 0} applied job(s) were added to the board as applied elsewhere (${applications?.duplicates ?? 0} already tracked). These profile changes wait for your decision:`);
  const resume = proposalPanel('resume', hooks, ({ dropped }) =>
    `Read from your resume by a model; each change shows the words of the resume it came from.${droppedNote(dropped)} These profile changes wait for your decision:`);

  const read = el('button', { type: 'button', id: 'read-resume', text: 'Import resume' });
  const hint = el('p', { id: 'resume-hint', class: 'note' });
  const reading = el('section', { id: 'resume-import-start', 'aria-label': 'Import resume' }, read, hint);
  read.addEventListener('click', () => {
    read.disabled = true;
    say(resume.result, 'Reading your resume…');
    resume.node.hidden = false;
    request('POST', '/api/import/resume', { ...(hooks.role?.() && { role: hooks.role() }) }).then((done) => {
      resume.result.textContent = '';
      resume.render(done.proposal);
      if (!done.proposal?.changes.length) say(resume.result, `Nothing in your resume differs from your profile.${droppedNote(done.dropped)}`);
      resume.node.hidden = false;
    }, (error) => say(resume.result, error.message, true)).finally(() => { read.disabled = false; });
  });

  const node = el('div', { id: 'imports' }, linkedin.node, resume.node, reading);
  return {
    node,
    load: () => Promise.all([
      request('GET', '/api/import/linkedin').then(({ proposal }) => linkedin.render(proposal), () => { linkedin.node.hidden = true; }),
      request('GET', '/api/import/resume').then(({ proposal, resumeAvailable }) => {
        resume.render(proposal);
        read.disabled = !resumeAvailable;
        hint.textContent = resumeAvailable
          ? 'Sends your resume to the model provider set in config.json (default: the Anthropic API) to read it. Nothing changes until you accept.'
          : 'Put your resume at ~/.job-applier/resume.pdf to import it.';
      }, () => { reading.hidden = true; }),
    ]),
  };
}
