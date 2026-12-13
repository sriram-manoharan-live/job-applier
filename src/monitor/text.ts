/**
 * Email text, reduced to what the classifier may look at (R41). Mail is hostile input: this only ever turns it into
 * a short plain string that regexes are run over. Nothing here follows links, loads resources or interprets markup
 * beyond deciding which text a reader would see.
 */

/** The classifier reads this much of a body. */
export const TEXT_LIMIT = 2048;
/** RFC 5322's line limit: no real subject is longer. */
export const SUBJECT_LIMIT = 998;
/** Raw body read before any markup is removed, so hostile mail cannot make the work unbounded. */
const RAW_LIMIT = 100_000;
const MAX_DEPTH = 256;

/** Zero-width characters, bidi controls, soft hyphens and other format characters: they render as nothing. */
const FORMAT = /\p{Cf}/gu;
const CONTROL = /\p{Cc}/gu;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Never shown as text, whatever their style. */
const NOT_TEXT = new Set(['script', 'style', 'head', 'title', 'template', 'noscript', 'svg', 'object', 'iframe']);
const BLOCK = /^(?:p|div|br|tr|td|th|li|ul|ol|table|h[1-6]|section|article|header|footer|blockquote|hr)$/;
/** Inline styles and attributes that hide an element from the reader. */
const HIDDEN = new RegExp([
  String.raw`display\s*:\s*none`,
  String.raw`visibility\s*:\s*hidden`,
  String.raw`(?<![\w-])opacity\s*:\s*0*(?:\.0+)?\s*(?:[;"'!]|$)`,
  String.raw`(?<![\w-])(?:max-)?(?:height|width)\s*:\s*0*(?:px)?\s*(?:[;"'!]|$)`,
  String.raw`mso-hide\s*:\s*all`,
  String.raw`(?:^|\s)hidden(?:\s|=|$)`,
  String.raw`aria-hidden\s*=\s*["']?true`,
].join('|'), 'i');
/**
 * A zero font size hides an element's own text, but responsive templates (MJML and the like) put it on wrappers to
 * close gaps and give the text inside a real size again, so a child's own size undoes it.
 */
const FONT_SIZE = /(?<![\w-])font-size\s*:\s*([0-9.]+)/i;
const ZERO_SIZE = /^0*(?:\.0*)?$/;
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)\b([^<>]*)>/g;
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"',
};
/** Typographic quotes and apostrophes, which NFKC keeps: the rules are written with plain ones. */
const QUOTES = /[\u2018\u2019\u201b\u02bc\u2032]/g;
const DOUBLE_QUOTES = /[\u201c\u201d\u201f\u2033]/g;

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec !== undefined ? Number(dec) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
  });
}

/** The text a reader would see: hidden and non-text elements dropped with their content, tags removed. */
function visibleText(html: string): string {
  const out: string[] = [];
  const open: { name: string; hidden: boolean; tiny: boolean }[] = [];
  let hidden = 0;
  let last = 0;
  const shown = () => hidden === 0 && !(open.at(-1)?.tiny ?? false);
  for (const match of html.matchAll(TAG)) {
    if (shown()) out.push(html.slice(last, match.index));
    last = match.index + match[0].length;
    const [, closing, rawName, attributes] = match as unknown as [string, string, string, string];
    const name = rawName.toLowerCase();
    if (hidden === 0 && BLOCK.test(name)) out.push(' ');
    if (closing) {
      const at = open.map((element) => element.name).lastIndexOf(name);
      // A stray closing tag closes nothing; a proper one also closes what was left open inside it.
      for (const element of at < 0 ? [] : open.splice(at)) if (element.hidden) hidden -= 1;
      continue;
    }
    if (VOID.has(name) || attributes.trimEnd().endsWith('/') || open.length >= MAX_DEPTH) continue;
    const isHidden = NOT_TEXT.has(name) || HIDDEN.test(attributes);
    const size = FONT_SIZE.exec(attributes)?.[1];
    open.push({ name, hidden: isHidden, tiny: size === undefined ? (open.at(-1)?.tiny ?? false) : ZERO_SIZE.test(size) });
    if (isHidden) hidden += 1;
  }
  if (shown()) out.push(html.slice(last));
  return out.join('');
}

const tidy = (text: string): string =>
  text.normalize('NFKC').replace(QUOTES, "'").replace(DOUBLE_QUOTES, '"').replace(FORMAT, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

/** At most `limit` UTF-8 bytes of `text`, cut on a character boundary. */
function clipBytes(text: string, limit: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > limit) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** Up to `TEXT_LIMIT` bytes of what a reader would see in the body, normalised. */
export function plainText(body: string): string {
  const raw = body.slice(0, RAW_LIMIT).replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  return clipBytes(tidy(decodeEntities(visibleText(raw))), TEXT_LIMIT);
}

/** The subject, normalised the same way. */
export function normalizeSubject(subject: string): string {
  return tidy(decodeEntities(subject.slice(0, SUBJECT_LIMIT * 2))).slice(0, SUBJECT_LIMIT);
}

/** Text with anything shaped like a link or an address removed: what may be shown or kept from a subject. */
export function withoutLinks(text: string): string {
  return text
    .replace(/\b(?:https?|ftp|mailto|javascript|data|tel|sms|file|ssh):\S*/gi, '[link]')
    .replace(/(?<!\S)\/\/\S+/g, '[link]')
    .replace(/\bwww\.\S+/gi, '[link]')
    .replace(/\S+@\S+/g, '[address]')
    // Bare hosts (`evil.example/x`) are links too once something renders them.
    .replace(/(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,63}(?![\p{L}\p{N}-])(?:[/?#]\S*)?/gu, '[link]');
}
