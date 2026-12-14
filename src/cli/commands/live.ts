import { createLiveAnswerer, type LiveAnswerer } from '../../ai/live.ts';
import { loadConfig, type LlmSettings } from '../../config/config.ts';
import type { HomePaths } from '../../home/layout.ts';
import { createProvider, type LlmProvider } from '../../llm/index.ts';
import type { CommandContext } from './types.ts';

export interface LiveCommandDeps {
  /** The model provider; by default the one config.json names. Tests pass a fake: no network. */
  provider?: (settings: LlmSettings) => LlmProvider;
  now?: () => Date;
}

/** Whether this command answers unknown questions with the model (R56): `--ai` / `--no-ai`, else `llm.liveAnswers`. */
export const liveWanted = (context: Pick<CommandContext, 'options'>, settings: Pick<LlmSettings, 'liveAnswers'>): boolean =>
  context.options['no-ai'] === true ? false : context.options['ai'] === true || settings.liveAnswers;

/** The live answerer for one application, or undefined when live answering is off. */
export async function liveAnswererFor(context: CommandContext, home: HomePaths, deps: LiveCommandDeps = {}): Promise<LiveAnswerer | undefined> {
  const settings = (await loadConfig(home.root)).llm;
  if (!liveWanted(context, settings)) return undefined;
  const provider = (deps.provider ?? ((chosen) => createProvider(chosen)))(settings);
  return createLiveAnswerer({ home, source: context.profileSource, provider, settings, ...(deps.now && { now: deps.now }) });
}

/** The same context with live answering off: for asking the candidate what the model left. */
export const withoutLive = <T extends Pick<CommandContext, 'options'>>(context: T): T =>
  ({ ...context, options: { ...context.options, ai: undefined, 'no-ai': true } });
