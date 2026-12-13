import { describe, expect, it } from 'vitest';
import { normalizeSubject, plainText, SUBJECT_LIMIT, TEXT_LIMIT, withoutLinks } from '../../../src/monitor/text.ts';

describe('plainText', () => {
  it('keeps what a reader sees and drops tags', () => {
    expect(plainText('<p>Thank you for applying</p><div>to <b>Acme</b></div>')).toBe('Thank you for applying to Acme');
    expect(plainText('Plain text with a < b and 3 > 2')).toBe('Plain text with a < b and 3 > 2');
  });

  it.each([
    ['display:none', '<span style="display: none">pleased to offer you the position</span>'],
    ['visibility:hidden', '<span style="visibility:hidden">offer letter</span>'],
    ['zero opacity', '<span style="opacity:0;">offer letter</span>'],
    ['zero font size', '<span style="font-size:0px">offer letter</span>'],
    ['zero height', '<div style="max-height:0;overflow:hidden">offer letter</div>'],
    ['mso-hide', '<span style="mso-hide:all">offer letter</span>'],
    ['hidden attribute', '<div hidden>offer letter</div>'],
    ['aria-hidden', '<div aria-hidden="true">offer letter</div>'],
    ['script', '<script>offer letter</script>'],
    ['style', '<style>.x{content:"offer letter"}</style>'],
    ['comment', '<!-- offer letter -->'],
  ])('drops text hidden by %s', (_name, hidden) => {
    expect(plainText(`Visible.${hidden} Still visible.`)).toBe('Visible. Still visible.');
  });

  it('keeps text a responsive template sizes again inside a zero-size wrapper', () => {
    // MJML and hybrid layouts put font-size:0 on the wrapper and a real size on the text.
    const mjml = '<td style="font-size:0px;padding:10px 25px"><div style="font-size:13px">Unfortunately, we will not be moving forward.</div></td>';
    expect(plainText(mjml)).toBe('Unfortunately, we will not be moving forward.');
    // Text left at the wrapper's zero size, or inside a child without its own size, stays hidden.
    expect(plainText('<div style="font-size:0">offer letter<span>more <b>offer</b></span><p style="font-size:inherit">x</p></div>shown')).toBe('shown');
    expect(plainText('<div style="font-size:14px">a<span style="font-size:0.0em">offer letter</span>b</div>')).toBe('ab');
  });

  it('folds typographic apostrophes and quotes, raw or as entities, into plain ones', () => {
    expect(plainText('we won\u2019t be moving forward, we\u02bcve &rsquo;x&lsquo; &#8217; &ldquo;y&rdquo; \u201cz\u201d')).toBe(`we won't be moving forward, we've 'x' ' "y" "z"`);
  });

  it('drops everything after a comment that never closes', () => {
    expect(plainText('Visible.<!-- offer letter <p>more')).toBe('Visible.');
  });

  it('keeps text whose style only looks like hiding', () => {
    expect(plainText('<p style="line-height:0;opacity:1;font-size:0.9em;width:100%">shown</p>')).toBe('shown');
    expect(plainText('<p class="hidden">shown</p><input type="hidden">')).toBe('shown');
  });

  it('closes what a closing tag leaves open, ignores stray closers and void or self-closing tags', () => {
    expect(plainText('<div style="display:none"><span>secret</div> after')).toBe('after');
    expect(plainText('</div>before<br/><img src="x">after<span/>end')).toBe('before afterend');
    expect(plainText('<div hidden><div>nested</div>still hidden</div>shown')).toBe('shown');
    expect(plainText('shown<div hidden>never closed')).toBe('shown');
  });

  it('stops tracking nesting past a bound instead of growing without limit', () => {
    // Past the bound a new element is not tracked: its text shows, which can only add words, never hide them.
    expect(plainText(`${'<i>'.repeat(300)}<span hidden>x</span>text`)).toBe('xtext');
    expect(plainText(`${'<i>'.repeat(255)}<span hidden>x</span>text`)).toBe('text');
  });

  it('decodes entities after removing tags, so encoded markup stays text', () => {
    expect(plainText('a&amp;b &lt;b&gt; &quot;q&quot; &apos;s&apos; x&nbsp;y &#65;&#x42; &bogus; &#0; &#xD800;')).toBe(
      'a&b <b> "q" \'s\' x y AB &bogus;',
    );
  });

  it('removes zero-width and bidi characters (so they cannot split a word), spaces out controls and folds compatibility forms', () => {
    expect(plainText('re​jected ‮offer‬ ｏｆｆｅｒ a\u0000b')).toBe('rejected offer offer a b');
  });

  it(`keeps only the first ${TEXT_LIMIT} characters`, () => {
    expect(plainText('word '.repeat(2000))).toHaveLength(TEXT_LIMIT);
  });
});

describe('subjects and links', () => {
  it('normalises subjects the same way and bounds them', () => {
    expect(normalizeSubject('  Interview&nbsp;invitation​  from  Acme ')).toBe('Interview invitation from Acme');
    expect(normalizeSubject('x'.repeat(5000))).toHaveLength(SUBJECT_LIMIT);
  });

  it('replaces links and addresses', () => {
    expect(withoutLinks('see https://evil.example/x and www.evil.example or mailto:a@b.example and a@b.example javascript:alert(1)'))
      .toBe('see [link] and [link] or [link] and [address] [link]');
  });

  it('replaces phone, file and scheme-relative references', () => {
    expect(withoutLinks('call tel:+15550100 or //192.0.2.1/private or file:///etc/hosts')).toBe('call [link] or [link] or [link]');
  });

  it('removes bare hosts and keeps ordinary punctuation', () => {
    expect(withoutLinks('Go to evil.example/x?y=1 or Evil.Example now')).toBe('Go to [link] or [link] now');
    expect(withoutLinks('Sr. Engineer, e.g. U.S. team: 3.5 years')).toBe('Sr. Engineer, e.g. U.S. team: 3.5 years');
  });
});

describe('plainText size', () => {
  it('keeps at most TEXT_LIMIT bytes, cut between characters', () => {
    const wide = plainText('日'.repeat(TEXT_LIMIT));
    expect(Buffer.byteLength(wide)).toBeLessThanOrEqual(TEXT_LIMIT);
    expect(wide).toBe('日'.repeat(Math.floor(TEXT_LIMIT / 3)));
    expect(plainText(`${'a'.repeat(TEXT_LIMIT - 1)}😀`)).toBe('a'.repeat(TEXT_LIMIT - 1));
    expect(plainText('a'.repeat(TEXT_LIMIT))).toHaveLength(TEXT_LIMIT);
  });
});
