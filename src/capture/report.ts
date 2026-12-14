/**
 * `apply capture --report` (R48): a summary of an unknown portal's application form that the
 * candidate can share, so a dedicated driver can be added. It holds the form's structure only:
 * labels, control kinds, which profile path each label maps to, button names and their walker
 * class, frame origins. Never a value; a label or name that holds one of the profile's values is
 * replaced by `[redacted]`.
 */
import type { Frame, Page } from 'playwright';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import { defaultTables, type MatchTables } from '../fill/match/index.ts';
import { scanText } from '../hygiene/pii.ts';
import { classifyButton, type ButtonClass } from '../engine/walker/buttons.ts';
import { readPage } from '../engine/walker/page-scripts/snapshot.ts';
import { readFields, wallSignals, type FieldInfo } from '../drivers/kit/page-scripts/fields.ts';
import type { DetectResult } from '../detect/index.ts';

/** What one frame shows, read in the browser. */
export interface FrameRead {
  url: string;
  fields: FieldInfo[];
  buttons: string[];
  indicator: string;
  wall: boolean;
}

export interface PortalReport {
  report: 'job-applier unknown-portal report';
  version: 1;
  host: string;
  /** Which known ATS detection saw, or that it saw none. */
  detection: string;
  accountWall: boolean;
  frames: {
    origin: string;
    stepIndicator: string;
    fields: { label: string; kind: FieldInfo['kind']; required: boolean; maps: string }[];
    buttons: { name: string; class: ButtonClass }[];
  }[];
}

export const redacted = '[redacted]';

/** The profile path a label maps to in the shared synonyms, `unknown`, or `ambiguous`. */
export function mapsTo(label: string, tables: MatchTables = defaultTables): string {
  const paths = [...tables.synonyms.get(normalizeQuestionKey(label)) ?? []];
  if (paths.length > 1) return 'ambiguous';
  return paths[0] ?? 'unknown';
}

/** A detector verdict in a few words, without its frames. */
export function detectionOf(result: DetectResult): string {
  if (result.kind === 'detected') return `${result.ats} (${result.via})`;
  return result.kind === 'mismatch' ? `mismatch: ${result.domAts.join(', ')}` : 'no known application system';
}

/** Builds the report from what the frames showed; `values` are the profile's own, kept out. */
export function buildReport(host: string, detection: string, frames: readonly FrameRead[], values: readonly string[]): PortalReport {
  const clean = (text: string) => scanText(text, { file: '', extraValues: [...values] }).length > 0 ? redacted : text;
  return {
    report: 'job-applier unknown-portal report',
    version: 1,
    host,
    detection,
    accountWall: frames.some((frame) => frame.wall),
    frames: frames.map((frame) => ({
      origin: URL.parse(frame.url)?.origin ?? 'unknown',
      stepIndicator: clean(frame.indicator),
      fields: frame.fields.map(({ label, kind, required }) => ({ label: clean(label), kind, required, maps: label ? mapsTo(label) : 'unknown' })),
      buttons: frame.buttons.map((name) => ({ name: clean(name), class: classifyButton(name) })),
    })),
  };
}

/** Reads every frame that can be read; one that cannot is left out. Nothing is clicked or typed. */
export async function readFrames(page: Page): Promise<FrameRead[]> {
  const reads: FrameRead[] = [];
  for (const frame of page.frames()) {
    const read = await readFrame(frame).catch(() => undefined);
    if (read && (read.fields.length > 0 || frame === page.mainFrame())) reads.push(read);
  }
  return reads;
}

async function readFrame(frame: Frame): Promise<FrameRead> {
  const snapshot = await readPage(frame);
  return {
    url: frame.url(),
    fields: await readFields(frame),
    buttons: snapshot.buttons.map(({ name }) => name).filter(Boolean),
    indicator: snapshot.indicator.text,
    wall: await wallSignals(frame, []),
  };
}

/** The report as the person reads it in the terminal. */
export function describeReport(report: PortalReport, file: string): string {
  const fields = report.frames.flatMap((frame) => frame.fields);
  const known = fields.filter(({ maps }) => maps !== 'unknown' && maps !== 'ambiguous').length;
  return [
    `Unknown-portal report saved to ${file}`,
    `  ${report.host}: ${report.detection}; ${report.frames.length} frame(s), ${fields.length} field(s), ${known} mapped to the profile` +
      `${report.accountWall ? '; an account wall is showing' : ''}.`,
    '  It holds labels and buttons, never values. Share it so a driver can be added for this portal.',
  ].join('\n');
}
