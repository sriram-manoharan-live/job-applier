import { parseArgs } from 'node:util';
import { isDryRun, loadProfile, defaultProfilePath } from '../profile/index.ts';
import type { Profile } from '../profile/index.ts';
import { stringLeaves } from '../log/index.ts';
import { createRedactor } from '../log/redact.ts';
import { formatVersion } from '../version.ts';
import { startHome } from '../home/startup.ts';
import { commandRegistry } from './commands/index.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './commands/types.ts';
import { OUTCOME_EXIT_CODE, redactResult } from './result.ts';
import type { CliResult } from './result.ts';

const USAGE = `Usage: apply [options] <command>\n\nCommands:\n  <url>                 Apply to a job URL\n  resolve|detect|fill|review|submit <url|appId>\n  status [appId]         Show application status\n  resume <appId>         Resume an application\n  capture <url>          Capture a job page\n  prune --older-than <d> Remove old captures\n\nOptions: --profile <path> --json --live --version --help\n`;
const SUBCOMMANDS = new Set(['resolve', 'detect', 'fill', 'review', 'submit']);
const REQUIRED_ONE = new Set(['resolve', 'detect', 'fill', 'review', 'submit', 'resume', 'capture']);

export interface MainDependencies {
  start?: () => Promise<unknown>;
  load?: (profilePath: string) => Promise<Profile>;
  registry?: Partial<Record<keyof typeof commandRegistry, CommandHandler>>;
  version?: () => string;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean' },
      version: { type: 'boolean' },
      json: { type: 'boolean' },
      live: { type: 'boolean' },
      profile: { type: 'string' },
      'older-than': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
}

function selectCommand(positionals: string[]): { name: keyof typeof commandRegistry; args: string[] } {
  if (!positionals.length) throw new Error('a command or URL is required');
  const [first, second, ...rest] = positionals;
  if (first === 'apply') {
    if (!second) throw new Error('apply requires a URL or subcommand');
    if (SUBCOMMANDS.has(second)) return { name: second as keyof typeof commandRegistry, args: rest };
    return { name: 'apply', args: [second, ...rest] };
  }
  if (first === 'status' || first === 'resume' || first === 'capture' || first === 'prune') {
    return { name: first, args: positionals.slice(1) };
  }
  // The executable itself is `apply`, so a bare first positional is the URL shorthand.
  return { name: 'apply', args: positionals };
}

function validateCommand(name: keyof typeof commandRegistry, args: string[], olderThan: string | undefined): void {
  if (REQUIRED_ONE.has(name) && args.length !== 1) throw new Error(`${name} requires exactly one URL or appId`);
  if (name === 'apply') {
    if (args.length !== 1) throw new Error('apply requires exactly one http(s) URL');
    if (!/^https?:\/\//i.test(args[0]!)) throw new Error('apply requires exactly one http(s) URL');
  }
  if (name === 'status' && args.length > 1) throw new Error('status accepts at most one appId');
  if (name === 'prune') {
    if (args.length) throw new Error('prune does not accept positional arguments');
    if (olderThan === undefined || !/^\d+(?:\.\d+)?$/.test(olderThan))
      throw new Error('prune requires --older-than <d>');
  } else if (olderThan !== undefined) throw new Error('--older-than is only valid with prune');
}

function resultFor(outcome: CommandOutcome): CliResult {
  const result: CliResult = {
    appId: outcome.appId ?? null,
    status: outcome.kind,
    step: outcome.step,
    exitCode: OUTCOME_EXIT_CODE[outcome.kind],
    screenshotDir: outcome.screenshotDir ?? null,
  };
  if (outcome.pendingQuestions !== undefined) result.pendingQuestions = outcome.pendingQuestions;
  if (outcome.blocked !== undefined) result.blocked = outcome.blocked;
  return result;
}

export async function main(
  argv: string[],
  out: { write(s: string): unknown } = process.stdout,
  err: { write(s: string): unknown } = process.stderr,
  deps: MainDependencies = {},
): Promise<number> {
  let redactor = createRedactor();
  let json = argv.includes('--json');
  try {
    await (deps.start ?? (() => startHome()))();
    const parsed = parse(argv);
    json = parsed.values.json === true;
    if (parsed.values.help) { out.write(USAGE); return 0; }
    if (parsed.values.version) { out.write(`${(deps.version ?? formatVersion)()}\n`); return 0; }

    const selected = selectCommand(parsed.positionals);
    validateCommand(selected.name, selected.args, parsed.values['older-than']);
    const profilePath = parsed.values.profile ?? defaultProfilePath();
    const profile = await (deps.load ?? loadProfile)(profilePath);
    const sensitiveValues = stringLeaves(profile);
    redactor = createRedactor(sensitiveValues);
    // A dummy profile is unconditionally dry-run, including when --live is supplied.
    const mode = isDryRun(profile) ? 'dry-run' : parsed.values.live ? 'live' : 'dry-run';
    const handler = deps.registry?.[selected.name] ?? commandRegistry[selected.name];
    const context: CommandContext = {
      command: selected.name,
      args: selected.args,
      options: { ...parsed.values, 'older-than': parsed.values['older-than'] },
      mode,
      profilePath,
    };
    const outcome = await handler(context);
    const result = redactResult(resultFor(outcome), redactor.text);
    if (json) out.write(`${JSON.stringify(result)}\n`);
    if (outcome.message) err.write(`${redactor.text(outcome.message)}\n`);
    return result.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unexpected CLI error';
    const safeMessage = redactor.text(message);
    if (json) {
      const result: CliResult = { appId: null, status: 'error', step: 'cli', exitCode: 1, screenshotDir: null };
      out.write(`${JSON.stringify(result)}\n`);
    }
    err.write(`${safeMessage}\n${json ? '' : USAGE}`);
    return 1;
  }
}
