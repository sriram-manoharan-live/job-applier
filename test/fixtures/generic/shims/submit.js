// The final submit and the email-code step: each click is posted to the fixture server, which records it.
(() => {
  const $ = (id) => document.getElementById(id);

  $('application').addEventListener('submit', (event) => event.preventDefault());
  $('submit').addEventListener('click', async () => {
    await fetch('/submit-click', { method: 'POST' });
    $('verification').hidden = false;
  });
  $('verify').addEventListener('click', async () => {
    await fetch('/verify', { method: 'POST', body: $('code').value });
    $('done').hidden = false;
  });
})();
