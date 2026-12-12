/** A step the driver knows about but nobody has written yet: loud on purpose (scope Q3). */
export class StepNotImplemented extends Error {
  readonly step: string;

  constructor(step: string) {
    super(`Workday step not implemented: ${step}`);
    this.name = 'StepNotImplemented';
    this.step = step;
  }
}

/** No step's marker is on the page: the page changed, or the driver is out of step with it. */
export class StepMarkerMissing extends Error {
  readonly step: string;

  constructor(step: string, detail: string) {
    super(`Workday step marker missing: ${step}${detail ? ` (${detail})` : ''}`);
    this.name = 'StepMarkerMissing';
    this.step = step;
  }
}
