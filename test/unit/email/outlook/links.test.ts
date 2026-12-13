import { describe, expect, it } from 'vitest';
import { linksFromHtml } from '../../../../src/email/outlook/links.ts';

describe('linksFromHtml', () => {
  it('returns the href as written and the collapsed anchor text, in document order', () => {
    const html = `<html><body><table><tr><td>
      <a href=" https://ats.example/verify?token=Abc&amp;x=1 " style="color:red">
        <span>Continue</span>   <b>here:</b>
      </a></td></tr></table>
      <p><a href="http://ats.example/privacy">Privacy</a></p></body></html>`;
    expect(linksFromHtml(html)).toEqual([
      { url: 'https://ats.example/verify?token=Abc&x=1', text: 'Continue here:' },
      { url: 'http://ats.example/privacy', text: 'Privacy' },
    ]);
  });

  it('omits empty text and ignores comments inside anchors', () => {
    expect(linksFromHtml('<a href="https://ats.example/a"><!-- c --><img src="x.png"></a>')).toEqual([{ url: 'https://ats.example/a' }]);
  });

  it('drops anchors without a usable absolute http(s) href', () => {
    const html = [
      '<a>no href</a>', '<a href="">empty</a>', '<a href="/relative">relative</a>', '<a href="javascript:alert(1)">js</a>',
      '<a href="mailto:a@ats.example">mail</a>', '<a href="//ats.example/x">scheme-relative</a>', '<a href="ftp://ats.example/x">ftp</a>',
      '<a href="https://ats.example/ok">ok</a>',
    ].join('');
    expect(linksFromHtml(html)).toEqual([{ url: 'https://ats.example/ok', text: 'ok' }]);
  });

  it('tolerates malformed markup and returns nothing for plain text', () => {
    expect(linksFromHtml('<p><a href="https://ats.example/x">unclosed <b>bold')).toEqual([{ url: 'https://ats.example/x', text: 'unclosed bold' }]);
    expect(linksFromHtml('Continue here: https://ats.example/x')).toEqual([]);
    expect(linksFromHtml('')).toEqual([]);
  });

  it('caps the number of links and the text length', () => {
    const many = Array.from({ length: 150 }, (_, index) => `<a href="https://ats.example/${index}">${'x'.repeat(600)}</a>`).join('');
    const links = linksFromHtml(many);
    expect(links).toHaveLength(100);
    expect(links[0]!.text).toHaveLength(500);
  });

  it('walks deeply nested markup without overflowing the stack', () => {
    const deep = `${'<div>'.repeat(5_000)}<a href="https://ats.example/deep">deep</a>`;
    expect(linksFromHtml(deep)).toEqual([{ url: 'https://ats.example/deep', text: 'deep' }]);
  });
});
