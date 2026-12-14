import type { CaptureDeps } from '../../capture/index.ts';
import type { CommandHandler } from './types.ts';

export function createCaptureCommand(deps: Partial<CaptureDeps> = {}): CommandHandler {
  return async (context) => {
    // Loaded on demand: capture brings in Playwright, which no other command should pay for.
    const { capture } = await import('../../capture/index.ts');
    return capture(context.args[0]!, {
      headless: context.options['headless'] === true,
      once: context.options['once'] === true,
      report: context.options['report'] === true,
      profile: context.profile,
    }, deps);
  };
}

export const captureCommand = createCaptureCommand();
