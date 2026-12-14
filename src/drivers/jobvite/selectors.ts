/**
 * Every selector the Jobvite driver depends on, in one place (scope Q3): a change in Jobvite's
 * markup is fixed here, and live QA refreshes these against a fresh capture. Fields are found by
 * their label text, not by id, so only the structure below has to hold.
 */
export const selectors = {
  /**
   * The application form itself; also the detection marker. Jobvite gives its form no class: the
   * `form.jv-form` elements on the page are the empty "paste your resume" boxes, so the form is the
   * one that holds questions.
   */
  form: 'form:has(.jv-form-field)',
  /** One question: a wrapper holding a label (or a fieldset's legend) and its control. */
  field: '.jv-form-field',
  /** The field's own caption; a radio option's label is not one, so a group without a legend has none. */
  label: '.jv-form-field-legend, .jv-form-field-label, legend, label:not(:has(input[type="radio"]))',
  /** Present in a label of a required question, as well as the controls' own attributes. */
  required: '.jv-required, .jv-required-label, [required], [aria-required="true"]',
  /** The same markers on the wrapper itself, which a descendant search does not see. */
  requiredSelf: 'xpath=self::*[contains(concat(" ", normalize-space(@class), " "), " jv-required ")]',
  /** The voluntary self-identification block (EEO); a field inside it is never asked about. */
  voluntary: 'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " jv-eeo ")]',
  /**
   * The resume section sits apart from the questions: a heading, a "Select" menu button and the list
   * of attached files. Its hidden file inputs (the resume's, then the cover letter's) live in
   * dropdowns elsewhere on the page.
   */
  resumeSection: '#attachResume',
  resumeHeader: '#jv-resume-header',
  resumeMenu: 'button[aria-haspopup]',
  fileInputs: '.jv-add-attachment input[type="file"]',
  /** Where the page lists an uploaded file's name, in the resume section and the additional-files one. */
  fileList: '.jv-file-list',
  coverSection: '.jv-additional-files',
  /** The control inside a field, most specific first; an `input` left over is a text-like one. */
  controls: [
    ['select', 'select'],
    ['file', 'input[type="file"]'],
    ['radio', 'input[type="radio"]'],
    ['checkbox', 'input[type="checkbox"]'],
    ['textarea', 'textarea'],
    ['text', 'input:not([type="hidden"], [type="button"], [type="submit"], [type="reset"], [type="image"])'],
  ],
  /** One radio option, whose text is the option's label. */
  radioOption: 'label:has(input[type="radio"])',
  /** A select's real options: the empty "Select…" placeholder is not one. */
  selectChoice: 'option:not([value=""])',
} as const;

/** The upload that takes the resume; any other file field (a cover letter) has no source. */
export const resumeLabel = /(?<!\p{L})(?:r[eé]sum[eé]|cv|curriculum vitae)(?!\p{L})/iu;

/** A document that is not the resume, even when its label mentions one ("Cover letter, not your resume"). */
export const coverLabel = /cover\s+letter|portfolio|transcript|(?:not|n't)\s+(?:\w+\s+){0,3}(?:resume|cv)|additional|other/i;

/** The control that sends the application. The guard refuses it in dry-run, and nothing here clicks it. */
export const submitName = /\bsubmit\b|send application|apply now/i;
