// Records every button click (by data-test or id) and posts a final button's click to
// /smartrecruiters/submitted, so tests can assert from both sides that Submit was never pressed.
window.__fixture = { clicks: [] };
document.addEventListener('click', (event) => {
  const button = event.target.closest('button, a');
  if (!button) return;
  const name = button.dataset.test || button.id;
  window.__fixture.clicks.push(name);
  if (button.dataset.final !== undefined) fetch('/smartrecruiters/submitted', { method: 'POST', body: name });
}, true);
