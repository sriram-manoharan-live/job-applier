// Stand-in for Greenhouse's embed/job_board/js: puts the hosted application for ?gh_jid into
// an iframe from another origin. No vendor code is shipped.
(() => {
  const app = document.getElementById('grnhse_app');
  const job = new URLSearchParams(window.location.search).get('gh_jid');
  if (!app || !job) return;
  const frame = document.createElement('iframe');
  frame.id = 'grnhse_iframe';
  frame.title = 'Greenhouse application';
  frame.width = '800';
  frame.height = '1200';
  frame.src = `${app.dataset.origin}/greenhouse/hosted.html?for=acme&token=${encodeURIComponent(job)}`;
  app.append(frame);
})();
