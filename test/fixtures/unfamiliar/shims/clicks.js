// Records every button click (by id) and posts a final button's click to /unfamiliar/submitted, so
// tests can assert from both sides that no final control was ever pressed.
window.__fixture = { clicks: [] };
document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  window.__fixture.clicks.push(button.id);
  if (button.dataset.final !== undefined) fetch('/unfamiliar/submitted', { method: 'POST', body: button.id });
}, true);
