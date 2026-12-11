export interface Marker {
  /** The ATS's name as people write it. */
  readonly name: string;
  /** Present only once the ATS's own UI is on the page. Never a generic attribute or class. */
  readonly selectors: readonly string[];
  /** A host page's slot for an embedded ATS frame: weaker, the frame itself is preferred. */
  readonly embed?: readonly string[];
}
