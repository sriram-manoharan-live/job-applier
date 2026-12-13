// Behaviour the Jobvite driver depends on: the resume file name shown after a selection, and the
// optional and follow-up questions. The form is left to submit natively, so a send that got through would
// be a POST on the fixture server, which the tests look for.
(() => {
  const params = new window.URLSearchParams(window.location.search);
  // ?unknown=1 adds a required question no profile can answer; ?notes=1 adds an optional one.
  if (params.has('unknown')) document.getElementById('jv-extra').hidden = false;
  if (params.has('notes')) document.getElementById('jv-notes').hidden = false;

  // Counts clicks on the resume "Select" menu: the driver sets the hidden input and must never open it.
  window.menuClicks = 0;
  document.querySelector('#attachResume button[aria-haspopup]')?.addEventListener('click', () => { window.menuClicks += 1; });

  // Needing sponsorship reveals a required follow-up question, as Jobvite's conditional questions do.
  const sponsor = document.getElementById('sponsor');
  sponsor.addEventListener('change', () => {
    document.getElementById('jv-visa').hidden = sponsor.value !== 'yes';
  });

  // Like the live page: a chosen file is listed in the section's .jv-file-list (resume, then cover letter).
  // An input inside a question (the multi-step fixture) lists it beside itself.
  const lists = [document.querySelector('#attachResume .jv-file-list'), document.querySelector('.jv-additional-files .jv-file-list')];
  document.querySelectorAll('input[type="file"]').forEach((input, index) => {
    input.addEventListener('change', () => {
      const name = input.files[0]?.name;
      (input.closest('.jv-form-field')?.querySelector('.jv-file-list') ?? lists[index]).replaceChildren(...(name ? [Object.assign(document.createElement('li'), { textContent: name })] : []));
    });
  });
})();
