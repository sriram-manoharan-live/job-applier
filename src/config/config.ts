import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import { ifPresent } from '../state/files.ts';

/** `~/.job-applier/config.json`. Only the `mail` section is defined here; other keys are kept. */
const outlookSchema = z.object({
  /** Public-client app registration (no secret) with the device-code flow enabled. */
  clientId: z.uuid(),
  tenant: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/).default('common'),
});

const mailSchema = z.object({
  provider: z.enum(['gmail', 'outlook']).default('gmail'),
  outlook: outlookSchema.optional(),
});

const configSchema = z.looseObject({
  mail: mailSchema.default({ provider: 'gmail' }),
});

export type AppConfig = z.infer<typeof configSchema>;
export type MailConfig = AppConfig['mail'];

export const configPath = (home: string): string => path.join(home, 'config.json');

async function readRaw(home: string): Promise<unknown> {
  // The cause is dropped on purpose: it would name the path, which can hold the user's name.
  const raw = await ifPresent(readFile(configPath(home), 'utf8')).catch(() => {
    throw new Error('Could not read config.json');
  });
  if (raw === undefined) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error('config.json is not valid JSON');
  }
}

/** The config, with defaults (Gmail) when the file or a key is missing. */
export async function loadConfig(home: string): Promise<AppConfig> {
  const parsed = configSchema.safeParse(await readRaw(home));
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`config.json is invalid at ${where}`);
  }
  return parsed.data;
}

/** Set `mail.provider`, keeping every other key (also unknown nested ones); written atomically, mode 0600. */
export async function saveMailProvider(home: string, provider: MailConfig['provider']): Promise<void> {
  await loadConfig(home); // refuses an invalid file rather than rewriting it
  // The raw file is edited, not the parsed copy: the schema strips keys it does not know.
  const raw = (await readRaw(home)) as { mail?: Record<string, unknown> };
  const next = { ...raw, mail: { ...raw.mail, provider } };
  configSchema.parse(next);
  await writeFileAtomic(configPath(home), `${JSON.stringify(next, null, 2)}\n`);
}
