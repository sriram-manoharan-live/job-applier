/** A role's directory name under `profiles/`: lowercase letters, digits and dashes. `base` is the shared layer. */
export const ROLE_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const BASE_LAYER = 'base';
export const DEFAULT_ROLE = 'default';

export const isRoleSlug = (value: string): boolean => ROLE_SLUG.test(value) && value !== BASE_LAYER;

/** "Software Engineer Lead" → `software-engineer-lead`; empty when nothing usable is left. */
export function slugify(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 48).replace(/-+$/, '');
}
