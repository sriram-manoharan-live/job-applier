import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatHits,
  isProbablyText,
  loadDummyProfileValues,
  parseAllowlist,
  profileValues,
  scanFiles,
  scanText,
} from '../../../src/hygiene/pii.ts';

// PII-like strings are built at runtime so the repo-wide scan does not flag this file.
const email = (user: string, domain: string): string => [user, domain].join('@');
const phone = (area: string, exchange: string, line: string): string => `(${area}) ${exchange}-${line}`;

const patterns = (text: string): string[] => scanText(text, { file: 'f.txt' }).map((h) => h.pattern);

describe('scanText: email', () => {
  it('flags a non-reserved domain with file, line and pattern only', () => {
    const value = email('jane', 'gmail.com');
    const hits = scanText(`ok\ncontact ${value} now\n`, { file: 'test/fixtures/a.html' });
    expect(hits).toEqual([{ file: 'test/fixtures/a.html', line: 2, pattern: 'email' }]);
    expect(JSON.stringify(hits)).not.toContain(value);
    expect(formatHits(hits)).not.toContain('jane');
  });

  it.each(['example.com', 'example.net', 'example.org', 'mail.example.com', 'EXAMPLE.ORG', 'a.test', 'a.example', 'a.invalid', 'a.localhost'])(
    'allows the reserved domain %s',
    (domain) => {
      expect(patterns(`x ${email('someone', domain)} y`)).toEqual([]);
    },
  );

  it('flags look-alikes of reserved domains', () => {
    expect(patterns(email('a', 'notexample.com'))).toEqual(['email']);
    expect(patterns(email('a', 'example.com.evil.io'))).toEqual(['email']);
  });

  it('flags a real address even when a reserved one is on the same line', () => {
    expect(patterns(`${email('a', 'example.com')} ${email('b', 'gmail.com')}`)).toEqual(['email']);
  });

  it('reports a pattern once per line', () => {
    expect(patterns(`${email('a', 'gmail.com')} ${email('b', 'gmail.com')}`)).toEqual(['email']);
  });
});

describe('scanText: phone', () => {
  it('flags a real-looking number and not its value', () => {
    expect(patterns(phone('212', '555', '1234'))).toEqual(['phone']);
  });

  it.each([
    ['dashes', ['212', '555', '1234'].join('-')],
    ['dots', ['212', '555', '1234'].join('.')],
    ['spaces', ['212', '555', '1234'].join(' ')],
    ['country code', `+1 ${['212', '555', '1234'].join('-')}`],
    ['non-555 exchange', phone('415', '867', '5309')],
    ['seven digits', ['867', '5309'].join('-')],
    ['555 outside 01xx', ['555', '0200'].join('-')],
    ['line 0099, just below the reserved range', ['555', '0099'].join('-')],
    ['E.164', ['+1', '212', '555', '1234'].join('')],
  ])('flags %s', (_name, value) => {
    expect(patterns(`call ${value} today`)).toEqual(['phone']);
  });

  it.each([
    ['555-0100', '555-0100'],
    ['555-0142', '555-0142'],
    ['555-0199', '555-0199'],
    ['full form', '(212) 555-0142'],
    ['dashed full form', '212-555-0100'],
    ['E.164 form', '+12125550142'],
  ])('allows %s', (_name, value) => {
    expect(patterns(`call ${value} today`)).toEqual([]);
  });

  it('ignores numeric ranges whose second part cannot be a NANP exchange', () => {
    expect(patterns('lines 120-1300, see 100-2000 ms, 212 100-2000')).toEqual([]);
  });

  it('ignores an E.164-like run glued to other digits or with a bad exchange', () => {
    expect(patterns(`x${['+1', '212', '555', '1234'].join('')}9 +12121551234`)).toEqual([]);
  });

  it('ignores digit runs inside longer tokens', () => {
    expect(patterns('sha512-abc2125551234def 2026-1207 v1.2.3 id=1234567890123')).toEqual([]);
  });
});

describe('scanText: ssn, address, profile values', () => {
  it('flags an SSN-like string', () => {
    expect(patterns(['123', '45', '6789'].join('-'))).toEqual(['ssn']);
    expect(patterns(`x${['123', '45', '6789'].join('-')}`)).toEqual([]);
  });

  it.each([
    ['123', 'Main', 'Street'],
    ['42', 'Elm', 'Ave'],
    ['9', 'Old', 'Mill', 'Rd'],
    ['1600', 'Pennsylvania', 'Boulevard'],
    ['350', '5th', 'Avenue'],
    ['500', 'W', '3rd', 'St'],
    ['1', 'E.', '42nd', 'St'],
    ['123', 'MAIN', 'ST'],
  ])('flags the street address %s', (...parts) => {
    expect(patterns(`ship to ${parts.join(' ')}, Town`)).toEqual(['street-address']);
  });

  it('does not flag ordinary prose with numbers', () => {
    expect(patterns('Node 23 on the main road to v4 of the street plan')).toEqual([]);
  });

  it('flags emails whose @ is percent- or HTML-encoded, but not reserved ones', () => {
    for (const at of ['%40', '&#64;', '&#064;', '&commat;', '%40'.toUpperCase()]) {
      expect(patterns(`form=jane${at}gmail.com&x=1`)).toEqual(['email']);
    }
    expect(patterns('form=someone%40example.com')).toEqual([]);
    expect(patterns('no at sign here gmail.com')).toEqual([]);
  });

  it('flags a profile phone written with other separators or bare digits, standalone only', () => {
    // Built at runtime so the repo-wide scan does not flag this file.
    const [a, b, c] = ['415', '777', '0123'];
    const extraValues = [`+1 (${a}) ${b}-${c}`, '94110', 'Zed', '+1 (212) 555-0100'];
    const scan = (text: string) =>
      scanText(text, { file: 'f', extraValues }).some((h) => h.pattern === 'profile-value');
    expect(scan(`tel=${a}${b}${c}`)).toBe(true);
    expect(scan(`call 1-${a}-${b}-${c} now`)).toBe(true);
    expect(scan(`call 1${a}${b}0124`)).toBe(false);
    expect(scan(`id 11${a}${b}${c}`)).toBe(false);
    expect(scan('tel=2125550100')).toBe(false); // a reserved 555-01xx value is fictional, not a leak
    expect(scan('zip 94110')).toBe(false); // too short to match on its own
  });

  it('flags profile values case-insensitively, standalone only, and ignores short ones', () => {
    const extraValues = ['Zebulon Quux', 'abc', 'Zeke', '94110', 'Q 94110'];
    const scan = (text: string) => scanText(text, { file: 'f', extraValues }).map((h) => h.pattern);
    expect(scan('hello zebulon QUUX!')).toEqual(['profile-value']);
    expect(scan('zip 94110')).toEqual([]); // no letter: too generic to match on
    expect(scan('at q 94110')).toEqual(['profile-value']);
    expect(scan('abc ab 941101')).toEqual([]);
    expect(scan('hi zeke')).toEqual(['profile-value']); // a 4-letter first name still counts
    expect(scan('xZebulon Quux')).toEqual([]);
    expect(scan('zebulon quuxy then zebulon quux')).toEqual(['profile-value']);
    const hits = scanText('see zebulon quux', { file: 'f', extraValues });
    expect(formatHits(hits).toLowerCase()).not.toContain('zebulon');
  });

  it('handles CRLF and reports 1-based lines', () => {
    const hits = scanText(`a\r\nb\r\n${email('x', 'gmail.com')}\r\n`, { file: 'f' });
    expect(hits.map((h) => h.line)).toEqual([3]);
  });
});

describe('allowlist', () => {
  const bad = email('x', 'gmail.com');

  it('suppresses by path and pattern, optionally by line', () => {
    const allow = parseAllowlist(
      ['# comment', '', 'docs/**:email  # trailing', 'src/*.ts:2:email', 'a.b:phone', 'fx/**/f.html:email'].join('\n'),
    );
    const scan = (file: string, text: string) => scanText(text, { file, allow }).map((h) => h.line);
    expect(scan('docs/deep/x.md', bad)).toEqual([]);
    expect(scan('docs/x.md', bad)).toEqual([]);
    expect(scan('src/a.ts', `${bad}\n${bad}`)).toEqual([1]);
    expect(scan('src/sub/a.ts', `${bad}\n${bad}`)).toEqual([1, 2]);
    expect(scan('other.md', bad)).toEqual([1]);
    expect(scan('aXb', phone('212', '555', '1234'))).toEqual([1]);
    expect(scan('a.b', phone('212', '555', '1234'))).toEqual([]);
    expect(scan('a.b', bad)).toEqual([1]);
    expect(scan('fx/f.html', bad)).toEqual([]); // `**/` also matches no folder
    expect(scan('fx/a/b/f.html', bad)).toEqual([]);
    expect(scan('fx/xf.html', bad)).toEqual([1]);
  });

  it.each([
    ['no pattern', 'a.txt'],
    ['unknown pattern', 'a.txt:cheese'],
    ['bad line', 'a.txt:x:email'],
    ['zero line', 'a.txt:0:email'],
    ['too many parts', 'a:1:2:email'],
    ['catch-all glob', '**:email'],
    ['star glob', '*:phone'],
  ])('rejects %s with the line number', (_name, line) => {
    expect(() => parseAllowlist(`# ok\n${line}`)).toThrow(/line 2/);
  });
});

describe('profileValues', () => {
  it('keeps only identifying string fields', () => {
    const profile = {
      person: { firstName: 'Zed', lastName: 'Skipped', preferredName: 'Zeddy' },
      contact: { email: 'e', phone: 'p', phoneType: 'mobile' },
      address: { line1: 'l1', city: 'c', postalCode: 12345 },
      links: { github: 'g', site: 's' },
      answers: { q: 'a' },
    };
    expect(profileValues(profile).sort()).toEqual(['Zed', 'Zeddy', 'e', 'g', 'l1', 'p', 's']);
    const withZip = profileValues({ address: { postalCode: 'AB1 2CD' } });
    expect(withZip).toEqual([]);
  });

  it('tolerates a malformed profile', () => {
    expect(profileValues(null)).toEqual([]);
    expect(profileValues('x')).toEqual([]);
    expect(profileValues({ person: 'x', links: null })).toEqual([]);
  });
});

describe('files', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'pii-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('isProbablyText rejects NUL bytes', () => {
    expect(isProbablyText(Buffer.from('plain'))).toBe(true);
    expect(isProbablyText(Buffer.from([65, 0, 66]))).toBe(false);
  });

  it('scanFiles reads relative to root, skips binary and missing files, reports oversized ones', async () => {
    await mkdir(path.join(dir, 'test/fixtures'), { recursive: true });
    await writeFile(path.join(dir, 'test/fixtures/a.html'), `<p>\n${email('jane', 'gmail.com')}</p>`);
    await writeFile(path.join(dir, 'ok.html'), email('someone', 'example.com'));
    await writeFile(path.join(dir, 'bin.dat'), Buffer.concat([Buffer.from([0]), Buffer.from(email('a', 'gmail.com'))]));
    await writeFile(path.join(dir, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
    const hits = await scanFiles(['test/fixtures/a.html', 'ok.html', 'bin.dat', 'big.txt', 'gone.txt'], { root: dir });
    expect(hits).toEqual([
      { file: 'test/fixtures/a.html', line: 2, pattern: 'email' },
      { file: 'big.txt', line: 0, pattern: 'too-large-to-scan' },
    ]);
    const allowed = await scanFiles(['big.txt'], { root: dir, allow: parseAllowlist('big.txt:too-large-to-scan\nbig.txt:email') });
    expect(allowed).toEqual([]);
  });

  it('scanFiles passes extraValues and allow through, and uses an injected reader', async () => {
    const readFile = async () => Buffer.from(`Zebulon Quux ${email('a', 'gmail.com')}`);
    const hits = await scanFiles(['x.txt'], {
      root: dir,
      readFile,
      extraValues: ['zebulon quux'],
      allow: parseAllowlist('x.txt:email'),
    });
    expect(hits.map((h) => h.pattern)).toEqual(['profile-value']);
  });

  it('scanFiles skips directories (submodules, links to folders) and rethrows other read errors', async () => {
    await mkdir(path.join(dir, 'a-dir'));
    expect(await scanFiles(['a-dir'], { root: dir })).toEqual([]);
    const readFile = async () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    };
    await expect(scanFiles(['x'], { root: dir, readFile })).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('loadDummyProfileValues reads identifying values from <home>/dummy/profile.json', async () => {
    await mkdir(path.join(dir, 'dummy'));
    await writeFile(
      path.join(dir, 'dummy/profile.json'),
      JSON.stringify({ person: { firstName: 'Zebulon' }, answers: { a: 'ignored' } }),
    );
    expect(await loadDummyProfileValues(dir)).toEqual(['Zebulon']);
  });

  it('loadDummyProfileValues defaults to the resolved home and returns [] when absent', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', path.join(dir, 'nowhere'));
    expect(await loadDummyProfileValues()).toEqual([]);
  });

  it('loadDummyProfileValues reports malformed JSON without quoting the profile', async () => {
    const err = await loadDummyProfileValues(dir, async () => '{"firstName": Zebulon Secret}').catch((e: unknown) => e);
    expect((err as Error).message).toBe('dummy/profile.json is not valid JSON');
  });

  it('loadDummyProfileValues rethrows other errors without echoing contents', async () => {
    await expect(
      loadDummyProfileValues(dir, async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      }),
    ).rejects.toThrow('denied');
  });
});

describe('formatHits', () => {
  it('prints file:line and pattern per hit', () => {
    expect(
      formatHits([
        { file: 'a', line: 1, pattern: 'email' },
        { file: 'b', line: 20, pattern: 'phone' },
      ]),
    ).toBe('a:1  email\nb:20  phone');
  });
});
