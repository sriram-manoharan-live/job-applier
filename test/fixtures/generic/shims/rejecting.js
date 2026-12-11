// Controls that look fillable but refuse or undo the value, so read-back must report it.
(() => {
  const $ = (id) => document.getElementById(id);
  const on = (id, type, handler) => $(id).addEventListener(type, handler);

  on('text', 'input', () => { $('text').value = ''; });
  on('select', 'change', () => { $('select').value = ''; });

  // Picking never commits; leaving the field discards the typed text.
  on('combo', 'input', () => { $('combo-list').hidden = false; });
  on('combo', 'blur', () => { $('combo').value = ''; });

  // The location picks its text but never sets coordinates.
  $('place-list').firstElementChild.addEventListener('click', () => { $('place').value = 'Springfield, Exampleland'; });

  // This one drops the text as soon as a suggestion is picked.
  $('stubborn-list').firstElementChild.addEventListener('click', () => { $('stubborn').value = ''; });

  on('checkbox', 'click', (event) => event.preventDefault());
  on('radio', 'click', (event) => event.preventDefault());
  on('month', 'blur', () => { $('month').value = ''; });
  on('late', 'input', () => {
    $('late-list').innerHTML = '<li role="option">Remote</li>';
    setTimeout(() => { $('late-list').innerHTML = '<li role="option">Remote</li>'.repeat(2); }, 300);
  });
  $('named-list').lastElementChild.addEventListener('click', () => {
    $('named-value').textContent = 'United States';
    $('named').remove();
  });
  on('swap-a', 'mouseover', () => {
    $('swap-a').setAttribute('aria-label', 'Late');
    $('swap-b').setAttribute('aria-label', 'Early');
  });
  // Like react-dropzone: takes the file, shows its name, then resets the input.
  on('file', 'change', () => {
    $('file-name').textContent = $('file').files[0].name;
    $('file').value = '';
  });
})();
