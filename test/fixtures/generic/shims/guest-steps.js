const form = document.querySelector('form');
const query = new URLSearchParams(window.location.search);
const submit = form.querySelector('[type=submit]');
window.clicks = [];
document.addEventListener('click', event => {
  if (event.target.matches('button, [type=submit]')) window.clicks.push(event.target.textContent || event.target.value);
});
if (query.has('ask')) submit.insertAdjacentHTML('beforebegin', '<label>Favourite project<input name="project" required></label>');
if (query.has('multi')) {
  submit.hidden = true;
  const next = document.createElement('button');
  next.type = 'button';
  next.textContent = 'Next';
  form.append(next);
  next.onclick = () => {
    if (query.has('validate') && !form.querySelector('[role=alert]')) {
      next.insertAdjacentHTML('beforebegin', '<p role="alert">Please check your email address.</p>');
      return;
    }
    window.location.hash = '/2';
    form.replaceChildren();
    form.innerHTML = query.has('wall')
      ? '<div data-login-wall><button>Create account</button><button>Send code</button></div>'
      : '<div data-review-summary>Review</div>';
    form.append(submit);
    submit.hidden = false;
  };
}
