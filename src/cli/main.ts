import { parseArgs } from 'node:util';
import {
  defaultRole, fileSource, finishProfileHint, inspectSource, isDryRun, isRoleSlug, loadFromSource, migrateLegacyProfile, onlyMissing,
  ProfileError, roleExists, roleSource, sourceRole,
} from '../profile/index.ts';
import type { LoadedProfile, ProfileSource, RoleState } from '../profile/index.ts';
import { homePaths, resolveHomeRoot } from '../home/layout.ts';
import { ApplicationStore } from '../state/index.ts';
import { stringLeaves } from '../log/index.ts';
import { createRedactor } from '../log/redact.ts';
import { formatVersion } from '../version.ts';
import { startHome } from '../home/startup.ts';
import { commandRegistry } from './commands/index.ts';
import { parseOlderThan } from './commands/prune.ts';
import { IMPORT_USAGE, isLlmProvider, validImportArgs } from './commands/import.ts';
import { MAIL_USAGE, validMailArgs } from './commands/mail.ts';
import { newDriverCommand } from './commands/new-driver.ts';
import { OWNED_USAGE, validOwnedArgs } from './commands/owned.ts';
import { profileCheckCommand, profileCommand, validProfileArgs } from './commands/profile.ts';
import type { CommandContext, CommandHandler, CommandIo, CommandOutcome, ProfileState } from './commands/types.ts';
import { OUTCOME_EXIT_CODE, redactResult, redactText } from './result.ts';
import type { CliResult } from './result.ts';

const USAGE = `Usage: apply [options] <command>\n\nCommands:\n  <url>                 Apply to a job URL\n  resolve|detect|fill|review|submit <url|appId>\n  status [appId]         Show application status, with the runs going now first\n  cancel <appId>         Stop an application's run: its window closes, nothing is submitted; resume it later\n  resume <appId>         Resume an application, answering pending questions (--draft: AI drafts first, for your approval)\n  draft <appId>          Draft answers to the pending questions with a model, from your own profile, answers, resume and\n                         LinkedIn export; you accept, edit or reject each (--accept all|<keys>, --yes skips the cost prompt)\n  capture <url> [--once] Save sanitized page snapshots (dummy profile only); --report: a summary of an unknown portal's\n                         form, without values, to share so a driver can be added\n  list [--status <s>]    List tracked applications\n  mark <appId> <status> [--note <text>]  Record where an application stands (applied: you sent it yourself on a job board)\n  show <appId>           One application with its timeline\n  portal [--no-open]     Open the local portal (loopback only) until Ctrl-C\n  import linkedin <export.zip|folder>  Add your applied jobs and propose profile changes from your own LinkedIn data export\n                         (--accept all|<ids> applies changes without asking, --copy keeps a copy in the imports folder, --no-applications skips the jobs)\n  import resume [resume.pdf]  Read your resume (default ~/.job-applier/resume.pdf) with a model and propose profile changes, each with its source quote\n                         (--accept all|<ids> as above, --provider anthropic|claude-code overrides config.json llm.provider)\n  import prune           Delete the proposals and copies kept under ~/.job-applier/imports\n  prune --older-than <d> Remove stored progress of finished applications older than <d> days (e.g. 90d)\n  mail status            Show which mailbox verification codes are read from\n  mail connect gmail|outlook  Read codes from Gmail (Orca) or Outlook (device-code sign-in, read-only)\n  mail sync | mail watch Update tracked applications from ATS and employer mail (once / every 10 minutes)\n  mail inbox             Messages the monitor could not place; then mail confirm <id>,\n                         mail assign <id> <appId> [status] or mail dismiss <id>\n  profile list|check|create <name>|copy <from> <to>|rename <from> <to>|delete <role>|default <role>\n                         Manage role profiles (a shared base plus one profile per kind of role)\n  setup --roles <comma-separated titles> [--resume <pdf>]  Review several new roles from one resume\n  setup [--title <t>] [--description <file>]  Claude drafts the role's profile and about 80 common answers from your resume,\n                         LinkedIn export and the role, saved to the role for your review (--yes skips the cost prompt)\n  report <appId>         Statuses, audit outcomes and local screenshot paths of one application, for the QA record (no values)\n  answers review [--accept all]  Accept, edit or reject the AI answers saved to a role\n  new-driver <name>      Scaffold a driver for a new ATS: spec, driver, fixture, mock-ATS flow stub and tests\n\nOptions: --role <role> (the role profile to use; default: config defaultRole)\n         --profile <path> (one profile file instead of role profiles) --json --live --headless --version --help\n         --answers <file.json> (resume: question keys to answers)\n         --assisted (apply <url> on Indeed, LinkedIn, ZipRecruiter, Glassdoor, Dice or Wellfound: open the posting in your\n         browser to apply there yourself, with the portal's answer panel; asked on a terminal)\n         --draft (apply <url>, resume: draft answers to pending questions) --yes (draft: send without asking)\n         --company <name> --job-id <id> (submit: the confirmation, instead of typing it)\n         --ai / --no-ai (apply <url>, fill, review, resume: answer unknown questions with Claude and save them to the role;\n         default: config llm.liveAnswers). A real submit waits until every AI answer it uses is reviewed.\n`;
const COMMANDS = new Set(['resolve', 'detect', 'fill', 'review', 'submit', 'status', 'cancel', 'resume', 'capture', 'prune', 'list', 'mark', 'show', 'mail', 'portal', 'import', 'profile', 'draft', 'setup', 'answers', 'report', 'owned', 'new-driver']);

/** The commands that run with a profile and so can be given a role. */
const ROLE_COMMANDS = new Set(['apply', 'resolve', 'detect', 'fill', 'review', 'submit', 'resume', 'capture', 'portal', 'import', 'setup', 'answers']);
/** The commands that can answer unknown questions with the model (R56). */
const LIVE_COMMANDS = new Set(['apply', 'fill', 'review', 'resume']);
/**
 * The commands a new candidate fills their profile with (first-run onboarding): they run on a role profile that is not
 * finished yet, and `portal` also with no role at all. Every other command needs a complete profile.
 */
const ONBOARDING_COMMANDS = new Set(['portal', 'import', 'setup']);
const REQUIRED_ONE = new Set(['resolve', 'detect', 'fill', 'review', 'submit', 'cancel', 'resume', 'capture', 'show', 'draft', 'report']);

export interface SourceRequest {
  /** `--role`. */
  role?: string | undefined;
  /** The application the command is about, whose stored role is used when `--role` is not given. */
  appId?: string | undefined;
}

export interface MainDependencies {
  start?: () => Promise<unknown>;
  load?: (source: ProfileSource) => Promise<LoadedProfile>;
  /** For the onboarding commands: the profile as stored, complete or not. */
  inspect?: (source: ProfileSource) => Promise<RoleState>;
  /** Where the profile comes from when `--profile` does not say. */
  source?: (request: SourceRequest) => Promise<ProfileSource>;
  profileCommand?: (args: string[]) => Promise<CommandOutcome>;
  newDriverCommand?: (args: string[]) => Promise<CommandOutcome>;
  /** `profile check`: reads the profile source it is given. */
  profileCheck?: (source: ProfileSource) => Promise<CommandOutcome>;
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
      report: { type: 'boolean' },
      profile: { type: 'string' },
      role: { type: 'string' },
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
      provider: { type: 'string' },
      draft: { type: 'boolean' },
      assisted: { type: 'boolean' },
      yes: { type: 'boolean' },
      ai: { type: 'boolean' },
      'no-ai': { type: 'boolean' },
      roles: { type: 'string' },
      resume: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
}

type CommandName = keyof typeof commandRegistry | 'profile' | 'new-driver';

const isProfileCheck = (name: CommandName, args: string[]) => name === 'profile' && args[0] === 'check';

function selectCommand(positionals: string[]): { name: CommandName; args: string[] } {
  if (!positionals.length) throw new Error('a command or URL is required');
  const first = positionals[0]!;
  if (COMMANDS.has(first)) {
    return { name: first as CommandName, args: positionals.slice(1) };
  }
  // The executable itself is `apply`, so a bare first positional is the URL shorthand.
  return { name: 'apply', args: positionals };
}

function validateCommand(
  name: CommandName, args: string[], options: ReturnType<typeof parse>['values'],
): void {
  const { once, answers, company, 'job-id': jobId, 'older-than': olderThan } = options;
  if (once && name !== 'capture') throw new Error('--once is only valid with capture');
  if (options.report !== undefined && name !== 'capture') throw new Error('--report is only valid with capture');
  if (name === 'new-driver') {
    if (args.length !== 1) throw new Error('new-driver requires exactly one driver name');
    if (options.profile !== undefined || options.role !== undefined) throw new Error('new-driver does not use a profile');
  }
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
  if (options.role !== undefined) {
    if (!ROLE_COMMANDS.has(name) && !isProfileCheck(name, args)) throw new Error(`--role is not valid with ${name}`);
    if (options.profile !== undefined) throw new Error('--role and --profile cannot be used together');
    if (!isRoleSlug(options.role)) throw new Error('--role takes a role name: lowercase letters, digits and dashes');
  }
  if (name === 'profile') {
    if (!validProfileArgs(args)) throw new Error('profile requires list, check, create <name>, copy <from> <to>, rename <from> <to>, delete <role> or default <role>');
    if (options.profile !== undefined && !isProfileCheck(name, args)) throw new Error('--profile is not used by profile: it manages role profiles');
  }
  if (name === 'list' && args.length) throw new Error('list does not accept positional arguments');
  if (options['no-open'] !== undefined && name !== 'portal') throw new Error('--no-open is only valid with portal');
  if (name === 'portal' && args.length) throw new Error('portal does not accept positional arguments');
  if (name === 'mark' && args.length !== 2) throw new Error('mark requires an appId and a status');
  if (name === 'status' && args.length > 1) throw new Error('status accepts at most one appId');
  if (name === 'mail' && !validMailArgs(args)) throw new Error(MAIL_USAGE);
  if (name === 'owned' && !validOwnedArgs(args)) throw new Error(OWNED_USAGE);
  if (name === 'import' && !validImportArgs(args)) throw new Error(IMPORT_USAGE);
  if ((options.ai !== undefined || options['no-ai'] !== undefined) && !LIVE_COMMANDS.has(name)) throw new Error('--ai and --no-ai are only valid with apply <url>, fill, review and resume');
  if (options.ai !== undefined && options['no-ai'] !== undefined) throw new Error('--ai and --no-ai cannot be used together');
  if ((options.title !== undefined || options.description !== undefined) && name !== 'setup') throw new Error('--title and --description are only valid with setup');
  if ((options.roles !== undefined || options.resume !== undefined) && (name !== 'setup' || options.roles === undefined || options.role !== undefined || options.title !== undefined || options.description !== undefined)) throw new Error('Use setup --roles <titles> [--resume <pdf>] without single-role options');
  if (name === 'setup' && args.length) throw new Error('setup does not accept positional arguments');
  if (name === 'answers' && (args.length !== 1 || args[0] !== 'review')) throw new Error('answers requires review');
  const drafting = name === 'draft' || options.draft === true || name === 'setup';
  if (options.assisted !== undefined && name !== 'apply') throw new Error('--assisted is only valid with apply <url>');
  if (options.draft !== undefined && name !== 'apply' && name !== 'resume') throw new Error('--draft is only valid with apply <url> and resume');
  if (options.draft !== undefined && options.answers !== undefined) throw new Error('--draft and --answers cannot be used together');
  if (options.yes !== undefined && !drafting) throw new Error('--yes is only valid with draft, --draft or setup');
  if (options.provider !== undefined && !(name === 'import' && args[0] === 'resume') && !drafting) throw new Error('--provider is only valid with import resume, draft, --draft or setup');
  if (options.provider !== undefined && !isLlmProvider(options.provider)) throw new Error('--provider takes anthropic or claude-code');
  if (name === 'import' && args[0] !== 'linkedin' && (options.copy !== undefined || options['no-applications'] !== undefined)) {
    throw new Error('--copy and --no-applications are only valid with import linkedin');
  }
  if (name !== 'import' && (options.copy !== undefined || options['no-applications'] !== undefined)) {
    throw new Error('--copy and --no-applications are only valid with import');
  }
  if (options.accept !== undefined && name !== 'import' && name !== 'draft' && name !== 'answers') throw new Error('--accept is only valid with import, draft and answers');
  if (name === 'prune') {
    if (args.length) throw new Error('prune does not accept positional arguments');
    if (parseOlderThan(olderThan) === undefined)
      throw new Error('prune requires --older-than <d>');
  } else if (olderThan !== undefined) throw new Error('--older-than is only valid with prune');
}

/**
 * The role profile to use without `--profile`: `--role`, else the role the application was filled with, else the
 * default role. A single `profile.json` from before roles is migrated first; one that is not valid stays in use,
 * so its errors are reported as before.
 */
export async function selectSource(request: SourceRequest, home: string = resolveHomeRoot()): Promise<ProfileSource> {
  const migration = await migrateLegacyProfile(home);
  if (migration.status === 'invalid') {
    if (request.role !== undefined) throw new Error('profile.json is not valid, so it has no roles yet: fix it first');
    return fileSource(migration.legacy);
  }
  if (request.role !== undefined) return roleSource(home, request.role);
  const stored = request.appId === undefined ? undefined
    : await new ApplicationStore(homePaths(home)).load(request.appId).catch(() => undefined);
  return roleSource(home, stored?.role ?? await defaultRole(home));
}

/** What an onboarding command runs with when its role does not exist yet: nothing at all. */
const NO_PROFILE = Object.freeze({ schemaVersion: 1, experience: [], education: [], skills: [], answers: {}, resumePath: '' }) as unknown as LoadedProfile;

/** The profile an onboarding command runs with, and how far along it is. */
async function onboardingProfile(
  source: ProfileSource, inspect: (source: ProfileSource) => Promise<RoleState>,
): Promise<{ profile: LoadedProfile; state: ProfileState }> {
  if (source.kind === 'role' && !await roleExists(source.home, source.role)) return { profile: NO_PROFILE, state: { kind: 'no-role' } };
  const found = await inspect(source);
  return found.complete
    ? { profile: found.profile, state: { kind: 'complete' } }
    : { profile: found.partial, state: { kind: 'incomplete', missing: found.missing } };
}

/** The profile every other command runs with: complete, or an error that says what is missing and where to fill it. */
async function completeProfile(source: ProfileSource, load: (source: ProfileSource) => Promise<LoadedProfile>): Promise<LoadedProfile> {
  try {
    return await load(source);
  } catch (error) {
    if (error instanceof ProfileError && onlyMissing(error.issues)) {
      throw new ProfileError(`${error.message}\n${finishProfileHint(error.issues)}`, error.issues);
    }
    throw error;
  }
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
  if (outcome.fillSummary !== undefined) result.fillSummary = outcome.fillSummary;
  if (outcome.blocked !== undefined) result.blocked = outcome.blocked;
  if (outcome.assist !== undefined) result.assist = outcome.assist;
  if (outcome.applications !== undefined) result.applications = outcome.applications;
  if (outcome.application !== undefined) result.application = outcome.application;
  if (outcome.pruned !== undefined) result.pruned = outcome.pruned;
  if (outcome.imported !== undefined) result.imported = outcome.imported;
  if (outcome.mail !== undefined) result.mail = outcome.mail;
  if (outcome.tracked !== undefined) result.tracked = outcome.tracked;
  if (outcome.trackedApplication !== undefined) result.trackedApplication = outcome.trackedApplication;
  if (outcome.roles !== undefined) result.roles = outcome.roles;
  if (outcome.mailSync !== undefined) result.mailSync = outcome.mailSync;
  if (outcome.inbox !== undefined) result.inbox = outcome.inbox;
  if (outcome.drafts !== undefined) result.drafts = outcome.drafts;
  if (outcome.profileCheck !== undefined) result.profileCheck = outcome.profileCheck;
  if (outcome.report !== undefined) result.report = outcome.report;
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
    let outcome: CommandOutcome;
    if (isProfileCheck(selected.name, selected.args)) {
      const source = parsed.values.profile !== undefined
        ? fileSource(parsed.values.profile)
        : await (deps.source ?? selectSource)({ role: parsed.values.role });
      // The paths can hold the user's name; nothing printed here quotes a value, and these are hidden regardless.
      sensitiveValues = [...(source.kind === 'file' ? [source.path] : []), parsed.values.profile].filter((value) => value !== undefined);
      redactor = createRedactor(sensitiveValues);
      outcome = await (deps.profileCheck ?? profileCheckCommand)(source);
    } else if (selected.name === 'profile') {
      outcome = await (deps.profileCommand ?? profileCommand)(selected.args);
    } else if (selected.name === 'new-driver') {
      outcome = await (deps.newDriverCommand ?? newDriverCommand)(selected.args);
    } else {
      const source = parsed.values.profile !== undefined
        ? fileSource(parsed.values.profile)
        : await (deps.source ?? selectSource)({ role: parsed.values.role, appId: selected.args[0] });
      // The path as given and as resolved: either can appear in a message, and either can hold the user's name.
      sensitiveValues = [
        ...(source.kind === 'file' ? [source.path] : []), ...[parsed.values.profile, parsed.values.answers].filter((value) => value !== undefined),
      ];
      redactor = createRedactor(sensitiveValues);
      const { profile, state } = ONBOARDING_COMMANDS.has(selected.name)
        ? await onboardingProfile(source, deps.inspect ?? inspectSource)
        : { profile: await completeProfile(source, deps.load ?? loadFromSource), state: { kind: 'complete' } as const };
      sensitiveValues.push(...stringLeaves(profile));
      redactor = createRedactor(sensitiveValues);
      // A dummy profile (any dummy part of a role profile) is unconditionally dry-run, including when --live is supplied;
      // so is a profile that is not complete yet.
      mode = isDryRun(profile) || state.kind !== 'complete' ? 'dry-run' : parsed.values.live ? 'live' : 'dry-run';
      const handler = deps.registry?.[selected.name as keyof typeof commandRegistry] ?? commandRegistry[selected.name as keyof typeof commandRegistry];
      const context: CommandContext = {
        command: selected.name,
        args: selected.args,
        options: { ...parsed.values, 'older-than': parsed.values['older-than'] },
        mode,
        profileSource: source,
        role: sourceRole(source),
        profile,
        ...(state.kind !== 'complete' && { profileState: state }),
        io: {
          ...(deps.io ?? { input: process.stdin, isTTY: process.stdin.isTTY === true }),
          output: err,
        },
        protect: (values) => {
          sensitiveValues.push(...values);
          redactor = createRedactor(sensitiveValues);
        },
      };
      outcome = await handler(context);
    }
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
    // The usage text helps with a mistyped command, not with a profile that needs work.
    err.write(`${safeMessage}\n${json || error instanceof ProfileError ? '' : USAGE}`);
    return 1;
  }
}
