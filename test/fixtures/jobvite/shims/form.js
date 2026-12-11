// Behaviour the Jobvite driver depends on: the resume file name shown after a selection, and the
// optional extra questions. The form is left to submit natively, so a send that got through would
// be a POST on the fixture server, which the tests look for.
(() => {
  const params = new window.URLSearchParams(window.location.search);
  // ?unknown=1 adds a required question no profile can answer; ?notes=1 adds an optional one.
  if (params.has('unknown')) document.getElementById('jv-extra').hidden = false;
  if (params.has('notes')) document.getElementById('jv-notes').hidden = false;

  for (const input of document.querySelectorAll('input[type="file"]')) {
    input.addEventListener('change', () => {
      input.parentElement.querySelector('.jv-file-name').textContent = input.files[0]?.name ?? '';
    });
  }
})();
