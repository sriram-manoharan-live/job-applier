import { prepareBatch } from '../../ai/batch.ts';
import { lstat, readFile } from 'node:fs/promises';
import { decideProfileDraft, planSetup, readProfileDraft, runSetup, type RoleBrief } from '../../ai/setup.ts';
import { loadConfig, saveLiveAnswers, type LlmSettings } from '../../config/config.ts';
import { formatUsd } from '../../draft/cost.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { createProvider, LlmError, type LlmProvider } from '../../llm/index.ts';
import { missingSections, profileStore, RoleError } from '../../profile/index.ts';
import { readRoleFiles } from '../../profile/roles.ts';
import { defaultResumePath, importResume, ResumeError } from '../../resume/index.ts';
import { createLineAsker, plain } from '../prompt.ts';
import type { CommandHandler, CommandOutcome } from './types.ts';

export interface SetupCommandDeps {
  home?: () => Promise<HomePaths>;
  provider?: (settings: LlmSettings) => LlmProvider;
  now?: () => Date;
}

const MAX_DESCRIPTION_BYTES = 200_000;

/**
 * `apply setup [--role <role>] [--title <t>] [--description <file>]` (R56): Claude drafts the role's profile (headline,
 * summary, skills) and pre-answers about 80 common questions from the resume PDF, the LinkedIn export and the role.
 * Every answer is saved to the role's bank marked as the model's, unreviewed; `apply answers review` or the portal's
 * Answers page is where the candidate accepts, edits or rejects them.
 */
export function createSetupCommand(deps: SetupCommandDeps = {}): CommandHandler {
  return async (context): Promise<CommandOutcome> => {
    const { io, options, profileSource: source } = context;
    if (source.kind !== 'role') return { kind: 'error', step: 'setup', message: 'Setup works on role profiles: drop --profile and pick a role with --role.' };
    const titles = options['roles'];
    const multiple = typeof titles === 'string';
    if (!multiple && context.profileState?.kind === 'no-role') return { kind: 'error', step: 'setup', message: noRoleMessage(source.role) };
    const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
    const config = (await loadConfig(home.root)).llm;
    const settings = { ...config, ...(typeof options['provider'] === 'string' && { provider: options['provider'] as LlmSettings['provider'] }) };
    const provider = (deps.provider ?? ((chosen) => createProvider(chosen)))(settings);
    if (multiple) {
      if (!io.isTTY) return { kind: 'blocked', step: 'setup', message: 'Review new roles in a terminal or the portal.' };
      const asker = createLineAsker(io);
      const yes = async (question: string) => (await asker.ask(question))?.trim().toLowerCase() === 'y';
      try {
        const batch = await prepareBatch(home, titles, provider, settings, options['resume'] as string | undefined);
        io.output.write(batch.cost + '\n');
        if (!options['yes'] && !await yes('Send sources to the model? [y/N] ')) return { kind: 'blocked', step: 'setup', message: 'Nothing was sent.' };
        const review = await batch.draft();
        io.output.write('Shared changes\n' + review.changes.map((change) => plain(change.label)).join('\n') + '\n');
        const selected = [];
        for (const { title, slug, draft, answers } of review.proposals) {
          io.output.write(JSON.stringify({ title, draft, answers }, null, 2).split('\n').map(plain).join('\n') + '\n');
          if (await yes('Save this role with the shared changes? [y/N] ')) selected.push(slug);
        }
        if (selected.length) await review.save(selected);
        return { kind: 'review', step: 'setup', message: 'Roles saved: ' + selected.length + '. Review AI answers before submitting.' };
      } catch (error) {
        if (error instanceof RoleError || error instanceof ResumeError || error instanceof LlmError) return { kind: 'error', step: 'setup', message: error.message };
        throw error;
      } finally {
        asker.close();
      }
    }
    const { role } = await readRoleFiles(source.home, source.role);
    const title = typeof options['title'] === 'string' ? options['title'] : String(role['title']);
    let description: string | undefined;
    if (typeof options['description'] === 'string') {
      const text = await readFile(options['description'], 'utf8').catch(() => undefined);
      if (text === undefined) return { kind: 'error', step: 'setup', message: 'Cannot read the role description file' };
      description = text.slice(0, MAX_DESCRIPTION_BYTES);
    } else if (typeof role['description'] === 'string') {
      description = role['description'];
    }
    const brief: RoleBrief = { title, ...(description && { description }) };
    // First run (onboarding): the profile is not finished, so the resume also proposes its missing sections.
    const missing = context.profileState?.kind === 'incomplete' ? missingSections(context.profileState.missing) : [];
    const resume = defaultResumePath(home);
    const fromResume = missing.length > 0 && await lstat(resume).then((info) => info.isFile(), () => false);
    const plan = await planSetup({ home, profile: context.profile, brief, provider, model: settings.model, pricing: settings.pricing });
    const billed = provider.kind === 'anthropic';
    io.output.write(`Setting up "${plain(title)}" with ${provider.label} from ${['your profile', plan.sources.resume && 'resume', plan.sources.linkedin && 'LinkedIn export'].filter(Boolean).join(', ')}: `
      + `a role profile and ${plan.questions.length} common answers (${plan.skipped.neverDraft} are yours to answer, ${plan.skipped.answered} already saved). `
      + `About ${plan.estimate.inputTokens.toLocaleString('en-US')} input and ${plan.estimate.outputTokens.toLocaleString('en-US')} output tokens, `
      + `${billed ? `≈ ${formatUsd(plan.estimate.usd)} (cap ${formatUsd(settings.maxSetupCostUsd)})` : 'billed to your Claude plan'}.\n`
      + (missing.length ? `Your profile is not finished (missing: ${missing.join(', ')}). ${fromResume
        ? 'Your resume is also read once more to propose the missing details; work authorization and voluntary answers stay yours to give.'
        : 'Import your resume or LinkedIn export to propose the missing details.'}\n` : ''));
    if (billed && plan.estimate.usd > settings.maxSetupCostUsd) {
      return { kind: 'blocked', step: 'setup', message: 'The estimate is over the cap: raise llm.maxSetupCostUsd in config.json to run setup.' };
    }
    const clock = deps.now && { now: deps.now };
    const asker = io.isTTY ? createLineAsker(io) : undefined;
    /** A yes on the terminal; no terminal, or input that ended, is a no. */
    const yes = async (question: string) => (await asker?.ask(question))?.trim().toLowerCase() === 'y';
    try {
      if (options['yes'] !== true && !await yes('Send your sources to the model? [y/N]: ')) {
        return { kind: 'blocked', step: 'setup', message: io.isTTY ? 'Nothing was sent.' : 'Nothing was sent: pass --yes to run setup without a terminal.' };
      }
      const proposed = fromResume
        ? (await importResume({ home, profile: profileStore(source), path: resume, provider, ...clock })).proposal.changes.length
        : undefined;
      const stats = await runSetup({ home, source, profile: context.profile, brief, provider, settings, plan, ...clock });
      const lines = [
        `Saved ${stats.answered} AI answer(s) to this role, marked for your review; ${stats.asked} left for you${stats.capReached ? ' (the cost cap stopped setup early)' : ''}.`
        + `${billed ? ` Cost ${formatUsd(stats.usd)}.` : ''}`,
      ];
      if (proposed !== undefined) {
        lines.push(`${proposed} profile change(s) proposed from your resume: review them on the Profile page of \`apply portal\` (or \`apply import resume --accept\`).`);
      }
      if (missing.length) lines.push(`Still to fill in before you can apply: ${missing.join(', ')} (the Profile page of \`apply portal\`).`);
      const draft = stats.profileDrafted ? await readProfileDraft(source) : undefined;
      if (draft && asker) {
        const shown = [['Headline', draft.headline], ['Summary', draft.summary], ['Skills', draft.skills.join(', ')]].filter(([, text]) => text);
        io.output.write(`\nDrafted role profile:\n${shown.map(([name, text]) => `  ${name}: ${plain(text!)}\n`).join('')}`);
        const use = await yes('Use it for this role? [y/N]: ');
        if (use) await decideProfileDraft(source, 'accept');
        lines.push(use ? 'The role profile was updated.' : 'The drafted role profile waits in the portal (Answers page).');
      } else if (draft) {
        lines.push('A drafted role profile waits for you in the portal (Answers page).');
      }
      if (!config.liveAnswers && await yes('Answer unknown questions with AI during applications too (llm.liveAnswers)? [y/N]: ')) {
        await saveLiveAnswers(home.root, true);
      }
      lines.push('Review the AI answers with `apply answers review` or in `apply portal`: a real submit waits until the ones it uses are reviewed.');
      return { kind: 'review', step: 'setup', message: lines.join('\n') };
    } catch (error) {
      if (error instanceof LlmError) return { kind: 'error', step: 'setup', message: error.message };
      throw error;
    } finally {
      asker?.close();
    }
  };
}

/** What setup and import say when the role they would fill does not exist yet: the exact commands. */
export const noRoleMessage = (role: string): string =>
  `No role profile "${role}" yet. Create it with \`apply profile create ${role}\` (and make it the default with \`apply profile default ${role}\`), `
  + 'or open `apply portal` and create your first role there.';

export const setupCommand = createSetupCommand();
