import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ZodIssue } from 'zod';
import { resolveHomeRoot } from '../home/layout.ts';
import { ProfileSchema, type Profile } from './schema.ts';

export interface ProfileIssue { path: string; message: string; /** For a role profile: the file, relative to `profiles/`. */ file?: string }
export type LoadedProfile = Profile & { resumePath: string };

export class ProfileError extends Error {
  readonly issues: ProfileIssue[];
  constructor(message: string, issues: ProfileIssue[] = []) {
    super(message);
    this.name = 'ProfileError';
    this.issues = issues;
  }
}

export function defaultProfilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveHomeRoot(env), 'profile.json');
}

function receivedType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function safePath(pathParts: PropertyKey[]): string {
  if (pathParts.length === 0) return '(root)';
  return pathParts.reduce<string>((result, part) => typeof part === 'number' ? `${result}[${part}]` : result ? `${result}.${String(part)}` : String(part), '');
}

export function formatIssue(issue: ZodIssue, actualInput?: unknown): ProfileIssue {
  const pathText = safePath(issue.path);
  const input = issue.input === undefined ? actualInput : issue.input;
  let message = 'invalid value';
  switch (issue.code) {
    case 'invalid_type':
      message = input === undefined ? 'required' : `expected ${issue.expected}, received ${receivedType(input)}`;
      break;
    case 'invalid_format': message = pathText === 'contact.email' ? 'expected an email address' : 'invalid format'; break;
    case 'invalid_value': message = pathText === 'schemaVersion' ? 'unsupported schemaVersion' : 'invalid value'; break;
    case 'invalid_union': message = 'invalid value'; break;
    case 'too_small': message = 'value is too small'; break;
    case 'unrecognized_keys': message = `unrecognized keys: ${issue.keys.join(', ')}`; break;
  }
  return { path: pathText, message };
}

export function parseProfile(data: unknown, source: string): LoadedProfile {
  const result = ProfileSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      let input: unknown = data;
      for (const part of issue.path) {
        if (input === null || typeof input !== 'object') {
          input = undefined;
          break;
        }
        input = Reflect.get(input, part);
      }
      return formatIssue(issue, input);
    });
    throw new ProfileError(`Invalid profile ${source}:\n${issues.map((item) => `  ${item.path}: ${item.message}`).join('\n')}`, issues);
  }
  const dir = path.dirname(source);
  const profile = { ...result.data, resumePath: path.resolve(dir, result.data.resume ?? 'resume.pdf') };
  return deepFreeze(profile);
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value !== null && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

export async function loadProfile(file = defaultProfilePath()): Promise<LoadedProfile> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ProfileError(`profile not found: ${file}`);
    throw error;
  }
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new ProfileError(`Invalid profile ${file}: not valid JSON`);
  }
  return parseProfile(data, file);
}
