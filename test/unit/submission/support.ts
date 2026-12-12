import type { ApplicationState } from '../../../src/state/index.ts';
import type { AtsTarget } from '../../../src/types.ts';
import { applicationId } from '../../../src/state/index.ts';

export const target: AtsTarget = {
  ats: 'greenhouse', boardToken: 'Acme-Corp', jobId: '4012', applyUrl: 'https://boards.example/acme/jobs/4012',
};
export const appId = applicationId(target);
const at = '2026-12-01T10:00:00.000Z';

/** A stored application whose review window is open, for a process with this pid. */
export function stored(overrides: Partial<ApplicationState> = {}): ApplicationState {
  return {
    schemaVersion: 1, appId, ats: 'greenhouse', target, mode: 'live', profileFingerprint: `p2:${'a'.repeat(64)}`,
    currentStep: 'review', completedSteps: ['contact'], fields: [], pendingQuestions: [],
    lastResult: { status: 'review', step: 'review' }, finished: false,
    session: { id: '11111111-1111-4111-8111-111111111111', pid: process.pid, startedAt: at, reviewReachedAt: at },
    createdAt: at, updatedAt: at,
    ...overrides,
  };
}
