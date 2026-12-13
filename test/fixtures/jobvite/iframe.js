// Stub of Jobvite's career-site embed script: like the real one, it reads the `p=job/<id>/apply`
// query of the employer page and puts the hosted application in an iframe inside the
// `.jv-careersite` div. The hosted page here is the cross-origin fixture, not jobs.jobvite.com.
(() => {
  const slot = document.querySelector('div.jv-careersite[data-careersite]');
  const job = /^job\/([\w-]+)\/apply$/.exec(new window.URLSearchParams(window.location.search).get('p') ?? '');
  if (!slot || !job) return;
  const frame = document.createElement('iframe');
  frame.title = 'Apply';
  frame.className = 'jv-careersite-iframe';
  frame.style.cssText = 'width:100%;height:1200px;border:0';
  // The query is passed on whole, so a test can ask the hosted page for its optional variants.
  frame.src = `${slot.dataset.hosted}/jobvite/apply.html${window.location.search}`;
  slot.append(frame);
})();
