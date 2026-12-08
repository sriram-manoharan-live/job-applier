import { createHash } from 'node:crypto';
import type { Profile } from './schema.ts';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'answers' && key !== 'resumePath').sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function profileFingerprint(profile: Profile & { resumePath?: string }): string {
  return `p1:${createHash('sha256').update(JSON.stringify(canonical(profile))).digest('hex').slice(0, 16)}`;
}
