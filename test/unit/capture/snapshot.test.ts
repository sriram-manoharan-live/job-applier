import { expect, it } from 'vitest';
import { sanitizeSnapshot } from '../../../src/capture/snapshot.ts';

it('scrubs navigation metadata, link hints, styles and URL credentials', () => {
  const html = sanitizeSnapshot(`
    <meta http-equiv="refresh" content="120">
    <meta http-equiv="Content-Security-Policy" content="default-src *">
    <link rel="stylesheet" href="theme.css">
    <link rel="preconnect" href="https://assets.invalid">
    <link rel="preload" as="script" href="bundle.js">
    <link rel="preload" href="unknown.png">
    <link href="no-rel.png">
    <link rel="preload" as="image" href="image.png">
    <link rel="canonical" href="/jobs/one?token=discarded">
    <a href="https://user:discarded@host.invalid/path?token=discarded">Link</a>
    <a href="https://:discarded@host.invalid/path">Password only</a>
    <a href="https://[invalid">Invalid URL</a>
    <a data-url="apply?token=discarded">Apply</a>
    <div class="chip">Label<span><input value="discarded"></span></div>
    <div contenteditable="false">Static text</div>
    <input role="checkbox" aria-checked="true" style="display: none">
  `, 'https://host.invalid/jobs');
  expect(html).not.toMatch(/discarded|rel="stylesheet"|rel="preconnect"|bundle\.js|120|style=/);
  expect(html).toContain('href="image.png"');
  expect(html).toContain('href="unknown.png"');
  expect(html).toContain('href="no-rel.png"');
  expect(html).toContain('href="/jobs/one"');
  expect(html).toContain('href="https://host.invalid/path"');
  expect(html).toContain('data-url="apply"');
  expect(html).toContain('<span><input></span>');
  expect(html).toContain('Static text');
  expect(html).toContain('aria-checked="false"');
});

it('keeps populated blank frames and skips empty ones', () => {
  expect(sanitizeSnapshot('<!-- empty -->', 'about:blank', true)).toBeUndefined();
  expect(sanitizeSnapshot('<body> \n</body>', 'about:blank', true)).toBeUndefined();
  expect(sanitizeSnapshot('<body>\nText</body>', 'about:blank', true)).toContain('Text');
  expect(sanitizeSnapshot('<form></form>', 'about:blank', true)).toContain('<form>');
  expect(sanitizeSnapshot('<frameset></frameset>', 'about:blank', true)).toBeUndefined();
});
