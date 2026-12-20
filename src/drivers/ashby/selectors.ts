// Every selector the Ashby driver depends on, in one place: a refresh against the live page
// (SRI-57) edits only this file. They describe the rendered DOM, which the server never sends (Q7).
const yesNo = '.ashby-application-form-boolean';
export const selectors = {
  /** The entry of one question; the first visible one is the driver's render signal. */
  entry: '.ashby-application-form-field-entry',
  title: '.ashby-application-form-question-title',
  /**
   * The title of a required question carries a `_required` class. The live page's classes are CSS-module names
   * (`_required_<hash>`), the fixture's the bare word: any class starting with it counts (the title's own class
   * comes first, so such a class always follows a space).
   */
  requiredTitle: '.ashby-application-form-question-title[class*=" _required"]',
  /** A control that says it is required itself, whatever its title shows. */
  requiredControl: '[required], [aria-required="true"]',
  /** The yes/no pair: two buttons, the chosen one has `aria-pressed="true"`. */
  yesNo,
  yesNoButton: `${yesNo} button`,
  /** Where the chosen place shows (the location input itself is cleared on commit). */
  locationValue: '.ashby-application-form-location-value',
  /** Present, with `aria-busy="true"`, while "autofill from resume" is parsing. */
  autofillBusy: '[data-testid="resume-autofill-status"][aria-busy="true"]',
  submitButton: '.ashby-application-form-submit-button',
  /** Labels of the options of a radio or checkbox group. */
  groupOption: 'label:has(input)',
  dropdownOption: 'option:not([value=""])',
} as const;

/** What the question's control is, first match wins. */
export const controlKinds = [
  ['file', 'input[type="file"]'],
  ['location', '[role="combobox"]'],
  ['yesno', selectors.yesNo],
  ['radio', 'input[type="radio"]'],
  ['checkbox', 'input[type="checkbox"]'],
  ['select', 'select'],
  ['textarea', 'textarea'],
  ['text', 'input'],
] as const;
