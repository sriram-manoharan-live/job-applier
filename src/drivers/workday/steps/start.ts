import { settles } from '../../../fill/primitives/core.ts';
import { byId, locate, type Selector } from '../selectors.ts';
import type { StepFill, WorkdayStep } from './types.ts';

/**
 * Where `/apply` lands on current tenants (seen live, SRI-96): "Start Your Application" offers
 * Autofill with Resume, Apply Manually and Use My Last Application. Only Apply Manually is used:
 * it needs no upload on this page and leads to the account step or My Information.
 */
const selectors = {
  applyManually: { automationId: 'applyManually', role: 'link', name: /^\s*apply manually\s*$/i },
} as const satisfies Record<string, Selector>;

const step: WorkdayStep = {
  name: 'start',
  order: -1,
  marker: byId('applyAdventurePage'),
  selectors,
  async fill({ root, fill, tenantHost }): Promise<StepFill> {
    await fill.guard(locate(root, selectors.applyManually), { kind: 'click' });
    if (!await settles(fill, async () => !await locate(root, byId('applyAdventurePage')).isVisible())) {
      return { blocked: {
        reason: 'login-required',
        detail: `Apply Manually on ${tenantHost} did not leave the start page. Go on in the browser window.`,
      } };
    }
    return { fields: [{ key: 'start', step: fill.step, status: 'skipped', reason: 'apply manually' }], advanced: true };
  },
};

export default step;
