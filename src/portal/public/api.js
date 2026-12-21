// Requests to the portal's own JSON API. Writes carry the session's CSRF token; errors keep the server's message
// and, for an invalid profile, its issues (paths and reasons, never values); a refusal because of runs going, those runs.

let csrf = '';

export class ApiError extends Error {
  constructor(message, status, issues, runs = []) {
    super(message);
    this.status = status;
    this.issues = issues;
    this.runs = runs;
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
  if (!response.ok) {
    throw new ApiError(data.error ?? `Request failed (${response.status})`, response.status, data.issues ?? [], Array.isArray(data.runs) ? data.runs : []);
  }
  return data;
}

/** The session, and with it the CSRF token every write needs. */
export async function loadSession() {
  const session = await request('GET', '/api/session');
  csrf = session.csrf;
  return session;
}

/** Controls the portal fills from the profile: the browser's own autofill must never write into them (SRI-124). */
const NO_AUTOFILL = new Set(['form', 'input', 'textarea', 'select']);

/** A new element with text (never HTML) and attributes. Forms and controls get `autocomplete="off"` unless given one. */
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  if (NO_AUTOFILL.has(tag)) node.setAttribute('autocomplete', 'off');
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

/**
 * A role profile picker (R55), hidden while the portal runs with one profile file. `load` fills it from
 * GET /api/roles, keeping the current choice, else the portal's default role.
 * @param {string} id @param {string} label @param {(role: string) => void} [onChange]
 */
export function rolePicker(id, label, onChange) {
  const select = el('select', { id });
  const node = el('div', { class: 'field role-picker', hidden: true }, el('label', { for: id, text: label }), select);
  if (onChange) select.addEventListener('change', () => onChange(select.value));
  const status = el('p', { role: 'status' });
  const name = el('input', { 'aria-label': 'New role name', maxlength: 100, placeholder: 'New role name' });
  name.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
  const controls = el('fieldset', {}, el('legend', { text: 'Manage roles' }), name);
  const manage = el('details', {}, el('summary', { text: 'Manage roles' }), controls, status);
  node.append(manage);
  for (const [action, text] of [['create', 'Create role'], ['rename', 'Rename'], ['copy', 'Copy role'], ['default', 'Set as default'], ['delete', 'Delete role']]) {
    const button = el('button', { type: 'button', text });
    controls.append(button);
    button.addEventListener('click', async () => {
      const role = select.value;
      if (action === 'delete' && !window.confirm(`Delete role "${role}" and its answers?`)) return;
      controls.disabled = true;
      try {
        const result = action === 'create'
          ? await request('POST', '/api/roles', { name: name.value })
          : await request('POST', '/api/roles/manage', { action, role, name: name.value, confirmed: true });
        await picker.load();
        select.value = result.selected ?? result.role.slug;
        name.value = '';
        say(status, 'Roles updated.');
        onChange(select.value);
      } catch (error) {
        // A refusal because of runs going names them, with Cancel (SRI-126); loaded on demand, as running.js uses this module.
        await import('./running.js').then(({ sayError }) => sayError(status, error));
      } finally {
        controls.disabled = false;
      }
    });
  }
  let roles = [];
  const picker = {
    node,
    select,
    /** The chosen role, or undefined without role profiles. */
    get value() { return node.hidden ? undefined : select.value; },
    /** The other roles, for copying to. */
    others: () => roles.filter(({ slug }) => slug !== select.value),
    async load() {
      const data = await request('GET', '/api/roles');
      roles = data.roles;
      manage.querySelector('summary').textContent = 'Manage roles · default: ' + (roles.find((role) => role.default)?.slug ?? 'none');
      node.hidden = !data.layered;
      const chosen = select.value || data.defaultRole;
      select.replaceChildren(...roles.map(({ slug, title }) => el('option', { value: slug, text: title === slug ? slug : `${title} (${slug})` })));
      select.value = roles.some(({ slug }) => slug === chosen) ? chosen : data.defaultRole ?? '';
      return data;
    },
  };
  return picker;
}

/** `path` with `?role=` when a role is chosen. */
export const withRole = (path, role) => role ? `${path}?role=${encodeURIComponent(role)}` : path;
