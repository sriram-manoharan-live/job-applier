import { answersCommand } from './answers.ts';
import { applyCommand } from './apply.ts';
import { cancelCommand } from './cancel.ts';
import { captureCommand } from './capture.ts';
import { detectCommand } from './detect.ts';
import { draftCommand } from './draft.ts';
import { fillCommand } from './fill.ts';
import { importCommand } from './import.ts';
import { ownedCommand } from './owned.ts';
import { portalCommand } from './portal.ts';
import { mailCommand } from './mail.ts';
import { pruneCommand } from './prune.ts';
import { reportCommand } from './report.ts';
import { resolveCommand } from './resolve.ts';
import { setupCommand } from './setup.ts';
import { resumeCommand } from './resume.ts';
import { reviewCommand } from './review.ts';
import { statusCommand } from './status.ts';
import { submitCommand } from './submit.ts';
import { listCommand, markCommand, showCommand } from './tracker.ts';

export const commandRegistry = {
  apply: applyCommand,
  resolve: resolveCommand,
  detect: detectCommand,
  fill: fillCommand,
  review: reviewCommand,
  submit: submitCommand,
  status: statusCommand,
  cancel: cancelCommand,
  resume: resumeCommand,
  capture: captureCommand,
  prune: pruneCommand,
  mail: mailCommand,
  list: listCommand,
  mark: markCommand,
  show: showCommand,
  portal: portalCommand,
  import: importCommand,
  draft: draftCommand,
  setup: setupCommand,
  answers: answersCommand,
  report: reportCommand,
  owned: ownedCommand,
};
