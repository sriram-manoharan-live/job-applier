import { parseArgs } from 'node:util';
import { isDryRun, loadProfile, defaultProfilePath } from '../profile/index.ts';
import type { LoadedProfile } from '../profile/index.ts';
import { stringLeaves } from '../log/index.ts';
import { createRedactor } from '../log/redact.ts';
import { formatVersion } from '../version.ts';
import { startHome } from '../home/startup.ts';
import { commandRegistry } from './commands/index.ts';
import { parseOlderThan } from './commands/prune.ts';
import { IMPORT_USAGE, validImportArgs } from './commands/import.ts';
import { MAIL_USAGE, validMailArgs } from './commands/mail.ts';
import type { CommandContext, CommandHandler, CommandIo, CommandOutcome } from './commands/types.ts';
import { OUTCOME_EXIT_CODE, redactResult, redactText } from './result.ts';
import type { CliResult } from './result.ts';

const USAGE = `Usage: apply [options] <command>\n\nCommands:\n  <url>                 Apply to a job URL\n  resolve|detect|fill|review|submit <url|appId>\n  status [appId]         Show application status\n  resume <appId>         Resume an application, answering pending questions\n  capture <url> [--once] Save sanitized page snapshots (dummy profile only)\n  list [--status <s>]    List tracked applications\n  mark <appId> <status> [--note <text>]  Record where an application stands\n  show <appId>           One application with its timeline\n  portal [--no-open]     Open the local portal (loopback only) until Ctrl-C\n  import linkedin <export.zip|folder>  Add your applied jobs and propose profile changes from your own LinkedIn data export\n                         (--accept all|<ids> applies changes without asking, --copy keeps a copy in the imports folder, --no-applications skips the jobs)\n  import prune           Delete the proposal and copies kept under ~/.job-applier/imports\n  prune --older-than <d> Remove stored progress of finished applications older than <d> days (e.g. 90d)\n  mail status            Show which mailbox verification codes are read from\n  mail connect gmail|outlook  Read codes from Gmail (Orca) or Outlook (device-code sign-in, read-only)\n  mail sync | mail watch Update tracked applications from ATS and employer mail (once / every 10 minutes)\n  mail inbox             Messages the monitor could not place; then mail confirm <id>,\n                         mail assign <id> <appId> [status] or mail dismiss <id>\n\nOptions: --profile <path> --json --live --headless --version --help\n         --answers <file.json> (resume: question keys to answers)\n         --company <name> --job-id <id> (submit: the confirmation, instead of typing it)\n`;
const COMMANDS = new Set(['resolve', 'detect', 'fill', 'review', 'submit', 'status', 'resume', 'capture', 'prune', 'list', 'mark', 'show', 'mail', 'portal', 'import']);

const REQUIRED_ONE = new Set(['resolve', 'detect', 'fill', 'review', 'submit', 'resume', 'capture', 'show']);

export interface MainDependencies {
  start?: () => Promise<unknown>;
  load?: (profilePath: string) => Promise<LoadedProfile>;
  registry?: Partial<Record<keyof typeof commandRegistry, CommandHandler>>;
  version?: () => string;
  io?: Pick<CommandIo, 'input' | 'isTTY'>;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean' },
      version: { type: 'boolean' },
      json: { type: 'boolean' },
      live: { type: 'boolean' },
      headless: { type: 'boolean' },
      once: { type: 'boolean' },
      profile: { type: 'string' },
      'older-than': { type: 'string' },
      answers: { type: 'string' },
      company: { type: 'string' },
      'job-id': { type: 'string' },
      status: { type: 'string' },
      note: { type: 'string' },
      'no-open': { type: 'boolean' },
      accept: { type: 'string' },
      copy: { type: 'boolean' },
      'no-applications': { type: 'boolean' },
    },
    allowPositionals: true,
    strict: true,
  });
}

function selectCommand(positionals: string[]): { name: keyof typeof commandRegistry; args: string[] } {
  if (!positionals.length) throw new Error('a command or URL is required');
  const first = positionals[0]!;
  if (COMMANDS.has(first)) {
    return { name: first as keyof typeof commandRegistry, args: positionals.slice(1) };
  }
  // The executable itself is `apply`, so a bare first positional is the URL shorthand.
  return { name: 'apply', args: positionals };
}

function validateCommand(
  name: keyof typeof commandRegistry, args: string[], options: ReturnType<typeof parse>['values'],
): void {
  const { once, answers, company, 'job-id': jobId, 'older-than': olderThan } = options;
  if (once && name !== 'capture') throw new Error('--once is only valid with capture');
  if (answers !== undefined && name !== 'resume') throw new Error('--answers is only valid with resume');
  if ((company !== undefined || jobId !== undefined) && name !== 'submit') {
    throw new Error('--company and --job-id are only valid with submit');
  }
  if (REQUIRED_ONE.has(name) && args.length !== 1) throw new Error(`${name} requires exactly one URL or appId`);
  if (name === 'apply') {
    if (args.length !== 1) throw new Error('apply requires exactly one http(s) URL');
    if (!/^https?:\/\//i.test(args[0]!)) throw new Error('apply requires exactly one http(s) URL');
  }
  if (name === 'capture' && !/^https?:\/\//i.test(args[0]!))
    throw new Error('capture requires exactly one http(s) URL');
  if (options.status !== undefined && name !== 'list') throw new Error('--status is only valid with list');
  if (options.note !== undefined && name !== 'mark') throw new Error('--note is only valid with mark');
  if (name === 'list' && args.length) throw new Error('list does not accept positional arguments');
  if (options['no-open'] !== undefined && name !== 'portal') throw new Error('--no-open is only valid with portal');
  if (name === 'portal' && args.length) throw new Error('portal does not accept positional arguments');
  if (name === 'mark' && args.length !== 2) throw new Error('mark requires an appId and a status');
  if (name === 'status' && args.length > 1) throw new Error('status accepts at most one appId');
  if (name === 'mail' && !validMailArgs(args)) throw new Error(MAIL_USAGE);
  if (name === 'import' && !validImportArgs(args)) throw new Error(IMPORT_USAGE);
  if (name !== 'import' && (options.accept !== undefined || options.copy !== undefined || options['no-applications'] !== undefined)) {
    throw new Error('--accept, --copy and --no-applications are only valid with import');
  }
  if (name === 'prune') {
    if (args.length) throw new Error('prune does not accept positional arguments');
    if (parseOlderThan(olderThan) === undefined)
      throw new Error('prune requires --older-than <d>');
  } else if (olderThan !== undefined) throw new Error('--older-than is only valid with prune');
}

function resultFor(outcome: CommandOutcome, mode: CommandContext['mode']): CliResult {
  const result: CliResult = {
    appId: outcome.appId ?? null,
    status: outcome.kind,
    mode,
    step: outcome.step,
    exitCode: OUTCOME_EXIT_CODE[outcome.kind],
    screenshotDir: outcome.screenshotDir ?? null,
  };
  if (outcome.pendingQuestions !== undefined) result.pendingQuestions = outcome.pendingQuestions;
  if (outcome.blocked !== undefined) result.blocked = outcome.blocked;
  if (outcome.applications !== undefined) result.applications = outcome.applications;
  if (outcome.application !== undefined) result.application = outcome.application;
  if (outcome.pruned !== undefined) result.pruned = outcome.pruned;
  if (outcome.imported !== undefined) result.imported = outcome.imported;
  if (outcome.mail !== undefined) result.mail = outcome.mail;
  if (outcome.tracked !== undefined) result.tracked = outcome.tracked;
  if (outcome.trackedApplication !== undefined) result.trackedApplication = outcome.trackedApplication;
  if (outcome.mailSync !== undefined) result.mailSync = outcome.mailSync;
  if (outcome.inbox !== undefined) result.inbox = outcome.inbox;
  return result;
}

export async function main(
  argv: string[],
  out: { write(s: string): unknown } = process.stdout,
  err: { write(s: string): unknown } = process.stderr,
  deps: MainDependencies = {},
): Promise<number> {
  let redactor = createRedactor();
  let sensitiveValues: string[] = [];
  let mode: CommandContext['mode'] = 'dry-run';
  let json = argv.includes('--json');
  try {
    await (deps.start ?? (() => startHome()))();
    const parsed = parse(argv);
    json = parsed.values.json === true;
    if (parsed.values.help) { out.write(USAGE); return 0; }
    if (parsed.values.version) { out.write(`${(deps.version ?? formatVersion)()}\n`); return 0; }

    const selected = selectCommand(parsed.positionals);
    validateCommand(selected.name, selected.args, parsed.values);
    const profilePath = parsed.values.profile ?? defaultProfilePath();
    sensitiveValues = [profilePath, ...(parsed.values.answers ? [parsed.values.answers] : [])];
    redactor = createRedactor(sensitiveValues);
    const profile = await (deps.load ?? loadProfile)(profilePath);
    sensitiveValues.push(...stringLeaves(profile));
    redactor = createRedactor(sensitiveValues);
    // A dummy profile is unconditionally dry-run, including when --live is supplied.
    mode = isDryRun(profile) ? 'dry-run' : parsed.values.live ? 'live' : 'dry-run';
    const handler = deps.registry?.[selected.name] ?? commandRegistry[selected.name];
    const context: CommandContext = {
      command: selected.name,
      args: selected.args,
      options: { ...parsed.values, 'older-than': parsed.values['older-than'] },
      mode,
      profilePath,
      profile,
      io: {
        ...(deps.io ?? { input: process.stdin, isTTY: process.stdin.isTTY === true }),
        output: err,
      },
      protect: (values) => {
        sensitiveValues.push(...values);
        redactor = createRedactor(sensitiveValues);
      },
    };
    const outcome = await handler(context);
    const result = redactResult(resultFor(outcome, mode), redactor.text, sensitiveValues);
    if (json) out.write(`${JSON.stringify(result)}\n`);
    if (outcome.message) err.write(`${redactText(outcome.message, redactor.text, sensitiveValues)}\n`);
    // The result is already out; a failure while closing the review window must not print a second one.
    await outcome.hold?.catch((error: unknown) => {
      const why = error instanceof Error ? error.message : 'browser cleanup failed';
      err.write(`${redactText(why, redactor.text, sensitiveValues)}\n`);
    });
    return result.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unexpected CLI error';
    const safeMessage = redactText(message, redactor.text, sensitiveValues);
    if (json) {
      const result: CliResult = { appId: null, status: 'error', mode, step: 'cli', exitCode: 1, screenshotDir: null };
      out.write(`${JSON.stringify(result)}\n`);
    }
    err.write(`${safeMessage}\n${json ? '' : USAGE}`);
    return 1;
  }
}
