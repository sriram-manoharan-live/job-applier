export { BOARD_RULES, classify, classifyBoardMail, MAIL_CLASSES, RULES, type BoardRule, type Classification, type MailClass, type Rule, type StageClass } from './classify.ts';
export {
  ATS_SENDER_DOMAINS, companyDomains, matchApplication, registrableDomain, senderAddress,
  type MatchCandidate, type MatchMessage, type MatchResult, type MatchSettings,
} from './match.ts';
export { inboxId, MonitorStore, seenKey, type InboxItem } from './store.ts';
export { messageKey, PASS_LIMIT, resolveInboxItem, syncMail, type AppliedMail, type InboxAction, type SyncDeps, type SyncReport } from './sync.ts';
export { normalizeSubject, plainText, withoutLinks } from './text.ts';
export { sleepUnlessAborted, stopOnSignals, watchMail, type WatchOptions } from './watch.ts';
