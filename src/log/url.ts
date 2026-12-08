/** Origin plus path only: no query, fragment or userinfo. Unparseable input is never echoed. */
export function sanitizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.origin === 'null' ? '[invalid-url]' : u.origin + u.pathname;
  } catch {
    return '[invalid-url]';
  }
}

/** Percent-decodes so redaction sees the real text; malformed escapes are left as they are. */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
