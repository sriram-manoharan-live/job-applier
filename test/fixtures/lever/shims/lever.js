// Fixture behaviour for Lever's apply page (R49), vanilla JS. Records every click by id and posts the
// real Submit button's click to /lever/submitted, so tests can assert from both sides that nothing was sent.
// Variants by query: ?ask=1 shows a required "Notice period" question; ?wall=1 adds a sign-in form;
// ?captcha=1 shows a visible hCaptcha checkbox frame.
window.__fixture = { clicks: [] };
const query = new URLSearchParams(window.location.search);
document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  window.__fixture.clicks.push(button.id);
  // On the mock ATS (pages under /job/) the overlay owns Submit.
  if (!window.location.pathname.startsWith('/job/') && (button.id === 'btn-submit' || button.id === 'hcaptchaSubmitBtn')) fetch('/lever/submitted', { method: 'POST', body: button.id });
}, true);
if (query.get('ask') === '1') document.querySelector('.notice').classList.remove('hidden');
if (query.get('wall') === '1') {
  document.getElementById('extras').innerHTML =
    '<div data-login-wall><h3>Sign in to continue</h3><label>Email <input name="user" type="email"></label>' +
    '<label>Password <input name="pass" type="password" autocomplete="current-password"></label></div>';
}
if (query.get('captcha') === '1') {
  document.getElementById('h-captcha').removeAttribute('data-size');
  document.getElementById('h-captcha').innerHTML =
    '<iframe title="Widget containing checkbox for hCaptcha security challenge" ' +
    'src="about:blank#https://newassets.hcaptcha.com/captcha/v1/static/hcaptcha.html#frame=checkbox" ' +
    'style="width:303px;height:78px"></iframe>';
}
