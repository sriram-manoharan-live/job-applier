import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import { ifPresent } from '../state/files.ts';
import { ROLE_SLUG } from '../profile/role-slug.ts';
import { SAFE_DOMAIN } from '../email/provider.ts';

/** `~/.job-applier/config.json`. Only `mail` and `defaultRole` are defined here; other keys are kept. */
const outlookSchema = z.object({
  /** Public-client app registration (no secret) with the device-code flow enabled. */
  clientId: z.uuid(),
  tenant: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/).default('common'),
});

const mailSchema = z.object({
  provider: z.enum(['gmail', 'outlook']).default('gmail'),
  outlook: outlookSchema.optional(),
});

/** Sender domains the ATSes send candidate mail from (R41). */
export const DEFAULT_ATS_SENDER_DOMAINS = [
  'greenhouse-mail.io', 'greenhouse.io', 'ashbyhq.com', 'myworkday.com', 'workday.com', 'jobvite.com',
  'lever.co', 'smartrecruiters.com', 'icims.com', 'workablemail.com',
] as const;

const domain = z.string().regex(SAFE_DOMAIN).transform((value) => value.toLowerCase());

const monitorSchema = z.object({
  /** Where ATS mail comes from. Replaces the default list when given. */
  atsSenderDomains: z.array(domain).min(1).max(50).default([...DEFAULT_ATS_SENDER_DOMAINS]),
  /** `apply mail watch`: minutes between passes. */
  intervalMinutes: z.number().int().min(1).max(1440).default(10),
  /** Company name (as `apply list` shows it) to the domains its recruiters write from. */
  companyDomains: z.record(z.string().min(1).max(100), z.array(domain).max(10)).default({}),
});

/** The model that reads a resume on `apply import resume` (R45). Effort is explicit: the model's own default is lower. */
const llmSchema = z.object({
  provider: z.enum(['anthropic', 'claude-code']).default('anthropic'),
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/).default('claude-opus-5-5'),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('high'),
  /** `apply draft` (R46): the most one batch of drafted answers may cost, in US dollars. */
  maxDraftCostUsd: z.number().min(0).max(100).default(2),
  /** R56: answer unknown questions with the model during a run, save them to the role and reuse them. */
  liveAnswers: z.boolean().default(false),
  /** R56: the most one setup wizard run may cost, and the most live answers may cost per application, in US dollars. */
  maxSetupCostUsd: z.number().min(0).max(100).default(5),
  maxApplicationCostUsd: z.number().min(0).max(100).default(1),
  /** R56: thinking effort for the setup wizard (thorough) and for live answers (quicker). */
  setupEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('high'),
  liveEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  /** US dollars per million tokens, for a model the built-in table does not list or whose price changed. */
  pricing: z.strictObject({
    input: z.number().min(0), output: z.number().min(0), cacheRead: z.number().min(0), cacheWrite: z.number().min(0),
  }).optional(),
});

/**
 * R33: the one job board the test-owned profile may act on. It is the candidate's own (a Greenhouse or Ashby trial),
 * so an application there only ever reaches them. Written by `apply owned bind` after the candidate confirms it.
 */
const ownedBoardSchema = z.strictObject({
  ats: z.enum(['greenhouse', 'ashby']),
  /** Greenhouse board token or Ashby org, lower case. */
  board: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/),
  /** The test job's URL as the candidate gave it (no query or fragment). */
  jobUrl: z.url({ protocol: /^https$/ }),
  confirmedAt: z.iso.datetime(),
});

/** The local portal (SRI-126): how many applications it fills at once. A run waiting at review does not count. */
const portalSchema = z.object({
  maxConcurrent: z.number().int().min(1).max(6).default(3),
});

const configSchema = z.looseObject({
  mail: mailSchema.default({ provider: 'gmail' }),
  /** The role profile a run uses when none is chosen (R55). */
  defaultRole: z.string().regex(ROLE_SLUG).optional(),
  monitor: monitorSchema.prefault({}),
  llm: llmSchema.prefault({}),
  portal: portalSchema.prefault({}),
  ownedBoard: ownedBoardSchema.optional(),
});

export type AppConfig = z.infer<typeof configSchema>;
export type MailConfig = AppConfig['mail'];
export type MonitorConfig = AppConfig['monitor'];
export type LlmSettings = AppConfig['llm'];
export type PortalSettings = AppConfig['portal'];
export type OwnedBoard = z.infer<typeof ownedBoardSchema>;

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

/** Changes the raw file (every other key kept, also unknown nested ones); written atomically, mode 0600. */
async function updateConfig(home: string, change: (raw: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  await loadConfig(home); // refuses an invalid file rather than rewriting it
  // The raw file is edited, not the parsed copy: the schema strips keys it does not know.
  const next = change((await readRaw(home)) as Record<string, unknown>);
  configSchema.parse(next);
  await writeFileAtomic(configPath(home), `${JSON.stringify(next, null, 2)}\n`);
}

/** Set `mail.provider`, keeping every other key. */
export async function saveMailProvider(home: string, provider: MailConfig['provider']): Promise<void> {
  await updateConfig(home, (raw) => ({ ...raw, mail: { ...raw['mail'] as Record<string, unknown> | undefined, provider } }));
}

/** Set `defaultRole`, keeping every other key. */
export async function saveDefaultRole(home: string, role: string): Promise<void> {
  await updateConfig(home, (raw) => ({ ...raw, defaultRole: role }));
}

/** Turn live AI answers (R56) on or off, keeping every other key. */
export async function saveLiveAnswers(home: string, on: boolean): Promise<void> {
  await updateConfig(home, (raw) => ({ ...raw, llm: { ...raw['llm'] as Record<string, unknown> | undefined, liveAnswers: on } }));
}

/** Bind the test-owned profile to one board (R33), keeping every other key. */
export async function saveOwnedBoard(home: string, board: OwnedBoard): Promise<void> {
  await updateConfig(home, (raw) => ({ ...raw, ownedBoard: ownedBoardSchema.parse(board) }));
}
