import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { WorkdayStep } from './types.ts';

const stepsDirectory = path.dirname(fileURLToPath(import.meta.url));
const notSteps = new Set(['index.ts', 'types.ts']);

function isStep(value: unknown, name: string): value is WorkdayStep {
  if (typeof value !== 'object' || value === null) return false;
  const step = value as Record<string, unknown>;
  const marker = step['marker'] as Record<string, unknown> | null | undefined;
  return step['name'] === name && Number.isInteger(step['order']) && typeof step['fill'] === 'function' &&
    typeof marker?.['automationId'] === 'string' && typeof step['selectors'] === 'object' && step['selectors'] !== null;
}

/**
 * Discovers `<directory>/<step>.ts`, each default-exporting a `WorkdayStep` named after its file, in
 * flow order. There is no central list: a later ticket fills a step by replacing its file.
 */
export async function loadSteps(directory: string = stepsDirectory): Promise<WorkdayStep[]> {
  const steps: WorkdayStep[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || notSteps.has(entry.name)) continue;
    const name = entry.name.slice(0, -'.ts'.length);
    const { default: step } = await import(/* @vite-ignore */ pathToFileURL(path.join(directory, entry.name)).href) as
      { default?: unknown };
    if (!isStep(step, name)) throw new Error(`Invalid Workday step: ${name}`);
    steps.push(step);
  }
  for (const [index, step] of steps.entries()) {
    const clash = steps.find((other, at) => at > index && (other.order === step.order ||
      other.marker.automationId === step.marker.automationId));
    if (clash) throw new Error(`Workday steps ${step.name} and ${clash.name} share an order or marker`);
  }
  return steps.sort((a, b) => a.order - b.order);
}
