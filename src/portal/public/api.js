// Requests to the portal's own JSON API. Writes carry the session's CSRF token; errors keep the server's message
// and, for an invalid profile, its issues (paths and reasons, never values).

let csrf = '';

export class ApiError extends Error {
  constructor(message, status, issues) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

export async function request(method, path, body) {
  const write = method !== 'GET';
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: write ? { 'content-type': 'application/json', 'x-csrf-token': csrf } : {},
    ...(write && { body: JSON.stringify(body ?? {}) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error ?? `Request failed (${response.status})`, response.status, data.issues ?? []);
  return data;
}

/** The session, and with it the CSRF token every write needs. */
export async function loadSession() {
  const session = await request('GET', '/api/session');
  csrf = session.csrf;
  return session;
}

/** A new element with text (never HTML) and attributes. */
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === undefined) continue;
    if (name === 'text') node.textContent = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children);
  return node;
}

/** Shows a message in a status line; `error` styles it as an alert. */
export function say(node, message, error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
}
