const INVALID = '[invalid-url]';

/** Origin plus path only: no query, fragment or userinfo. Unparseable input is never echoed. */
export function sanitizeUrl(raw: string): string {
  if (raw === 'about:blank') return raw;
  try {
    const u = new URL(raw);
    return u.origin === 'null' ? INVALID : u.origin + u.pathname;
  } catch {
    return INVALID;
  }
}

const URL_IN_TEXT = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>`]+/gi;

/** Sanitizes every absolute URL embedded in free text (e.g. a Playwright error message). */
export function sanitizeUrlsInText(text: string): string {
  return text.replace(URL_IN_TEXT, sanitizeUrl);
}

const ESCAPE_RUN = /(?:%[\da-f]{2})+/gi;
const MAX_DECODE_PASSES = 3;

/**
 * Percent-decodes so redaction sees the real text. Each run of escapes is decoded on its own, so
 * one malformed escape does not stop the rest decoding; repeated to undo double encoding.
 */
export function safeDecode(text: string): string {
  let current = text;
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    const next = current.replace(ESCAPE_RUN, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
    if (next === current) break;
    current = next;
  }
  return current;
}
