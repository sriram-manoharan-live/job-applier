/**
 * The automation browser fills from the profile only (SRI-124): Chromium's own autofill and password
 * manager are switched off in the profile's Preferences before every launch. Chromium rewrites the
 * file when it exits, so a single seeding would not hold; every other preference is kept.
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

type Prefs = Record<string, unknown>;

export const autofillOff: Readonly<Prefs> = {
  autofill: { profile_enabled: false, credit_card_enabled: false },
  credentials_enable_service: false,
  profile: { password_manager_enabled: false },
};

const isObject = (value: unknown): value is Prefs => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `base` with `over` written into it, nested objects merged. */
export function mergePrefs(base: Prefs, over: Readonly<Prefs>): Prefs {
  const merged: Prefs = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = merged[key];
    merged[key] = isObject(value) && isObject(current) ? mergePrefs(current, value) : value;
  }
  return merged;
}

async function readPrefs(file: string): Promise<Prefs> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : {};
  } catch {
    // Chromium would discard an unreadable file too.
    return {};
  }
}

/** Writes the autofill-off preferences into `<userDataDir>/Default/Preferences`, keeping the rest. */
export async function disableAutofill(userDataDir: string): Promise<void> {
  const dir = path.join(userDataDir, 'Default');
  const file = path.join(dir, 'Preferences');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const prefs = mergePrefs(await readPrefs(file), autofillOff);
  await writeFile(file, JSON.stringify(prefs), { mode: 0o600 });
  await chmod(file, 0o600);
}
