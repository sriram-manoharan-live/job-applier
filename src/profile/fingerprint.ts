import { createHash } from 'node:crypto';
import type { Profile } from './schema.ts';

function canonical(value: unknown, excludeProfileFields = false): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !excludeProfileFields || (key !== 'answers' && key !== 'resumePath'))
      .sort(([a], [b]) => a < b ? -1 : 1)
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function profileFingerprint(profile: Profile & { resumePath?: string }): string {
  return `p1:${createHash('sha256').update(JSON.stringify(canonical(profile, true))).digest('hex').slice(0, 16)}`;
}
