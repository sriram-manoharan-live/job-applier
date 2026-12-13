// Shows one page of the multi-page Greenhouse fixture (?page=1, 2, sponsor, 3) before the
// Greenhouse shim wires its widgets. Next goes to the next page as a new load; needing visa
// sponsorship adds the sponsorship details page. Only the last page offers Submit.
(() => {
  const params = new window.URLSearchParams(window.location.search);
  const page = params.get('page') ?? '1';
  const template = document.querySelector(`template[data-page="${page}"]`);
  document.getElementById('page').append(template.content.cloneNode(true));
  document.getElementById('page-title').textContent = template.dataset.title;
  for (const other of document.querySelectorAll('template')) other.remove();

  const last = page === '3';
  const show = (id, visible) => { document.getElementById(id).hidden = !visible; };
  show('back', page !== '1');
  show('next', !last);
  show('send-code', last);
  show('submit', last);

  const visit = (name) => {
    params.set('page', name);
    window.location.search = params.toString();
  };
  const sponsorship = document.getElementById('sponsorship');
  sponsorship?.addEventListener('change', () => window.sessionStorage.setItem('sponsorship', sponsorship.value));
  const after = { 1: '2', 2: () => (window.sessionStorage.getItem('sponsorship') === '1' ? 'sponsor' : '3'), sponsor: '3' };
  const before = { 2: '1', sponsor: '2', 3: '2' };
  document.getElementById('next').addEventListener('click', () => {
    const next = after[page];
    visit(typeof next === 'function' ? next() : next);
  });
  document.getElementById('back').addEventListener('click', () => visit(before[page]));
})();
