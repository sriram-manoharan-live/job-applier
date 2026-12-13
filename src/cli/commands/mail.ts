import { loadConfig, saveMailProvider } from '../../config/index.ts';
import { configuredMailProvider, outlookAuthFor, type MailProvider, type MailProviderId } from '../../email/index.ts';
import { OutlookNotConnectedError, type OutlookAuth } from '../../email/outlook/index.ts';
import type { MailConfig } from '../../config/index.ts';
import { ensureHome, homePaths, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import {
  MonitorStore, PASS_LIMIT, resolveInboxItem, stopOnSignals, syncMail, watchMail,
  type InboxAction, type InboxItem, type SyncReport,
} from '../../monitor/index.ts';
import { ApplicationStore } from '../../state/index.ts';
import { isStatus, Tracker } from '../../tracker/index.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

export interface MailCommandDeps {
  home?: () => Promise<string>;
  outlookAuth?: (mail: MailConfig) => OutlookAuth;
  /** The configured mailbox, for `sync` and `watch`. */
  provider?: (root: string) => Promise<MailProvider>;
  now?: () => Date;
  /** Stops `watch`; defaults to Ctrl-C / SIGTERM. */
  stop?: () => { signal: AbortSignal; release: () => void };
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const PROVIDERS = new Set<MailProviderId>(['gmail', 'outlook']);
const ID_WIDTH = 12;

/**
 * `apply mail` arguments: `status`, `connect gmail|outlook`, `sync`, `watch`, `inbox`,
 * `assign <id> <appId> [status]`, `confirm <id>` or `dismiss <id>`.
 */
export function validMailArgs(args: string[]): boolean {
  const [action, ...rest] = args;
  switch (action) {
    case 'status': case 'sync': case 'watch': case 'inbox': return rest.length === 0;
    case 'connect': return rest.length === 1 && PROVIDERS.has(rest[0] as MailProviderId);
    case 'confirm': case 'dismiss': return rest.length === 1;
    case 'assign': return (rest.length === 2 || rest.length === 3) && (rest[2] === undefined || isStatus(rest[2]));
    default: return false;
  }
}

export const MAIL_USAGE = 'mail requires `status`, `connect gmail|outlook`, `sync`, `watch`, `inbox`, `assign <id> <appId> [status]`, `confirm <id>` or `dismiss <id>`';

const summary = (report: SyncReport): string => {
  const lines = report.applied.map(({ appId, class: kind, status, outcome }) =>
    `  ${appId.slice(0, ID_WIDTH)}  ${kind}  -> ${status}${outcome === 'refused' ? ' (not applied: the status cannot move back)' : outcome === 'duplicate' ? ' (already recorded)' : ''}`);
  return [
    `Mail: ${report.scanned} new message(s), ${report.applied.filter(({ outcome }) => outcome === 'moved' || outcome === 'same').length} applied, ${report.inboxed} waiting in \`apply mail inbox\`${report.failed ? `, ${report.failed} could not be read (retried next pass)` : ''}.`,
    ...(report.inboxFull ? ['  The inbox is full: clear some with `apply mail confirm|assign|dismiss`; the rest of the mail waits until then.'] : []),
    ...(report.truncated ? [`  More matching mail than one pass reads (${PASS_LIMIT}); older messages are read on the next passes.`] : []),
    ...lines,
  ].join('\n');
};

const inboxRow = (item: InboxItem): string => [
  item.id.slice(0, 8), item.receivedAt.slice(0, 10), item.class.padEnd(10), item.reason.padEnd(17), item.senderDomain, `"${item.subject}"`,
  ...(item.candidates.length ? [`apps: ${item.candidates.map((appId) => appId.slice(0, ID_WIDTH)).join(', ')}`] : []),
].join('  ');

/** Gmail's sign-in belongs to Orca, so only Outlook reports `connected`. */
const done = (provider: MailProviderId, connected: boolean | undefined, message: string): CommandOutcome =>
  ({ kind: 'review', step: 'mail', mail: { provider, ...(connected === undefined ? {} : { connected }) }, message });

/**
 * R40: which mailbox verification codes are read from. R41: `sync`/`watch` keep the tracker current from ATS and
 * employer mail; `inbox`, `assign`, `confirm` and `dismiss` are the candidate's say on what was not clear. Outlook signs in with the device-code flow
 * (Mail.Read only) and keeps its tokens in the Keychain; Gmail uses Orca's Google connector.
 */
export function createMailCommand({
  home = async () => (await ensureHome(resolveHomeRoot())).root,
  outlookAuth = (mail) => outlookAuthFor(mail),
  provider = (root) => configuredMailProvider(root),
  now,
  stop = stopOnSignals,
  sleep,
}: MailCommandDeps = {}): CommandHandler {
  const stores = (root: string) => {
    const paths: HomePaths = homePaths(root);
    const clock = now ? { now } : {};
    return { paths, tracker: new Tracker(paths, clock), store: new MonitorStore(paths, clock) };
  };

  const jobIds = (paths: HomePaths) => async () => new Map((await new ApplicationStore(paths).list())
    .flatMap(({ appId, state }) => (state ? [[appId, state.target.jobId] as const] : [])));

  const pass = async (root: string, signal?: AbortSignal) => {
    const { settings, deps } = await monitorDeps(root);
    return syncMail({ ...deps, settings, ...(now ? { now } : {}), ...(signal ? { signal } : {}) });
  };

  const monitorDeps = async (root: string) => {
    const { monitor } = await loadConfig(root);
    const { paths, tracker, store } = stores(root);
    return { settings: monitor, deps: { provider: await provider(root), tracker, store, jobIds: jobIds(paths) } };
  };

  const sync = async (root: string): Promise<CommandOutcome> => {
    const report = await pass(root);
    return { kind: 'review', step: 'mail', mailSync: report, message: summary(report) };
  };

  const watch = async (context: CommandContext, root: string): Promise<CommandOutcome> => {
    const { monitor } = await loadConfig(root);
    const { signal, release } = stop();
    const reports: SyncReport[] = [];
    context.io.output.write(`Watching mail every ${monitor.intervalMinutes} minute(s); press Ctrl-C to stop.\n`);
    try {
      await watchMail({
        pass: () => pass(root, signal),
        intervalMs: monitor.intervalMinutes * 60_000,
        signal,
        onPass: (report) => {
          reports.push(report);
          context.io.output.write(`${summary(report)}\n`);
        },
        onError: (error) => context.io.output.write(`Mail pass failed: ${error instanceof Error ? error.message : 'unknown error'}\n`),
        ...(sleep ? { sleep } : {}),
      });
    } finally {
      release();
    }
    const total: SyncReport = {
      scanned: reports.reduce((sum, report) => sum + report.scanned, 0),
      applied: reports.flatMap((report) => report.applied),
      inboxed: reports.reduce((sum, report) => sum + report.inboxed, 0),
      failed: reports.reduce((sum, report) => sum + report.failed, 0),
      truncated: reports.some((report) => report.truncated),
      inboxFull: reports.some((report) => report.inboxFull),
    };
    return { kind: 'review', step: 'mail', mailSync: total, message: `Stopped watching mail after ${reports.length} pass(es).` };
  };

  const inbox = async (root: string): Promise<CommandOutcome> => {
    const items = await stores(root).store.inbox();
    return {
      kind: 'review', step: 'mail', inbox: items,
      message: items.length
        ? ['Messages waiting for you (confirm, assign or dismiss):', ...items.map(inboxRow)].join('\n')
        : 'No messages are waiting.',
    };
  };

  const decide = async (root: string, id: string, action: InboxAction): Promise<CommandOutcome> => {
    const { tracker, store } = stores(root);
    const { item, entry } = await resolveInboxItem({ tracker, store }, id, action);
    return {
      kind: 'review', step: 'mail', inbox: [item],
      ...(entry ? { appId: entry.appId, trackedApplication: entry } : {}),
      message: entry ? `${entry.appId.slice(0, ID_WIDTH)} is now ${entry.status}.` : `Dismissed ${item.id.slice(0, 8)}.`,
    };
  };

  const connect = async (context: CommandContext, root: string, provider: MailProviderId): Promise<CommandOutcome> => {
    const { mail } = await loadConfig(root);
    if (provider === 'gmail') {
      await saveMailProvider(root, 'gmail');
      return done('gmail', undefined, 'Verification codes are now read from Gmail through Orca\'s Google connector.');
    }
    // The account address is not repeated: CLI output never carries the candidate's details.
    await outlookAuth(mail).connect((instructions) => context.io.output.write(`${instructions}\n`));
    await saveMailProvider(root, 'outlook');
    return done('outlook', true, 'Outlook connected with read-only mail access. Verification codes are now read from Outlook.');
  };

  const status = async (root: string): Promise<CommandOutcome> => {
    const { mail } = await loadConfig(root);
    if (mail.provider === 'gmail') {
      return done('gmail', undefined, 'Mail provider: Gmail, through Orca\'s Google connector.');
    }
    if (!mail.outlook) {
      return done('outlook', false, 'Mail provider: Outlook, not set up. Set mail.outlook.clientId in config.json, then run `apply mail connect outlook`.');
    }
    const auth = outlookAuth(mail);
    if (!(await auth.status()).connected) {
      return done('outlook', false, 'Mail provider: Outlook, not connected. Run `apply mail connect outlook`.');
    }
    // A cached account is not enough: the sign-in may have expired, been revoked or widened.
    const unusable = await auth.getAccessToken().then(() => undefined, (error: unknown) => error);
    if (unusable instanceof OutlookNotConnectedError) {
      return done('outlook', false, `Mail provider: Outlook, not usable. ${unusable.message}`);
    }
    if (unusable) throw unusable;
    return done('outlook', true, 'Mail provider: Outlook, connected with read-only mail access.');
  };

  return async (context) => {
    const root = await home();
    const [action, first, second, third] = context.args;
    switch (action) {
      case 'connect': return connect(context, root, first as MailProviderId);
      case 'sync': return sync(root);
      case 'watch': return watch(context, root);
      case 'inbox': return inbox(root);
      case 'assign': return decide(root, first!, { kind: 'assign', appId: second!, ...(third === undefined ? {} : { status: third }) });
      case 'confirm': return decide(root, first!, { kind: 'confirm' });
      case 'dismiss': return decide(root, first!, { kind: 'dismiss' });
      default: return status(root);
    }
  };
}

export const mailCommand = createMailCommand();
