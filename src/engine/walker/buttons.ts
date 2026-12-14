/**
 * What a button on an application page does to the flow (R47). Only `advance` is ever clicked to
 * leave a page; `final` (submit, apply, send) never is, in any mode: review is where the candidate
 * decides (R15, R16). A button whose words point both ways, or that only half-matches, is
 * `ambiguous`: the walker asks the candidate instead of guessing.
 */
export type ButtonClass = 'advance' | 'final' | 'back' | 'ambiguous' | 'other';

/** Lower case, no accents, no arrows or punctuation, single spaces: "Weiter ›" reads "weiter". */
export function normalizeName(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const table = (...names: string[]) => new Set(names.map(normalizeName));

/** Whole names that leave a page for the next one. */
const advanceNames = table(
  'next', 'next step', 'next page', 'continue', 'save and continue', 'save & continue', 'save and next',
  'proceed', 'review', 'review application', 'review my application', 'go to review', 'continue to review',
  // German, French, Spanish, Italian, Dutch, Portuguese, Polish.
  'weiter', 'nächster schritt', 'fortfahren', 'speichern und weiter',
  'suivant', 'continuer', 'enregistrer et continuer', 'étape suivante',
  'siguiente', 'continuar', 'guardar y continuar',
  'avanti', 'continua', 'prossimo', 'successivo',
  'volgende', 'doorgaan', 'próximo', 'seguinte', 'dalej', 'następny',
);

/** Whole names that send the application. */
const finalNames = table(
  'submit', 'submit application', 'submit my application', 'submit your application', 'apply', 'apply now',
  'send', 'send application', 'finish', 'complete', 'complete application', 'done and submit',
  'absenden', 'bewerben', 'jetzt bewerben', 'senden', 'abschicken', 'bewerbung absenden', 'abschließen',
  'envoyer', 'soumettre', 'postuler', 'envoyer ma candidature', 'terminer',
  'enviar', 'postularse', 'aplicar', 'enviar solicitud', 'finalizar',
  'invia', 'inviare', 'candidati', 'invia candidatura',
  'verzenden', 'solliciteren', 'indienen', 'wyślij', 'aplikuj',
);

/** Whole names that return to the previous page. */
const backNames = table(
  'back', 'previous', 'go back', 'prev', 'previous step', 'zurück', 'précédent', 'retour', 'anterior', 'atrás',
  'volver', 'indietro', 'precedente', 'terug', 'vorige', 'voltar', 'wstecz',
);

/** A word that sends: a name holding one is never clicked, even when it also says "continue". */
const finalWord = /\b(?:submit|apply|send|finish|complete|absenden|bewerben|senden|abschicken|envoyer|soumettre|postuler|enviar|postularse|invia|candidati|verzenden|solliciteren|indienen)\b/;
/** A word that advances, in a name that is not one of the whole names above. */
const advanceWord = /\b(?:next|continue|proceed|weiter|fortfahren|suivant|continuer|siguiente|continuar|avanti|continua|volgende|doorgaan|proximo|seguinte|dalej)\b/;

/** A driver's own whole names (R48), checked before the tables: final first. */
export interface ButtonRules {
  advance?: readonly string[];
  final?: readonly string[];
}

const inRule = (names: readonly string[] | undefined, normal: string) => !!names?.some((name) => normalizeName(name) === normal);

export function classifyButton(name: string, rules?: ButtonRules): ButtonClass {
  const normal = normalizeName(name);
  if (!normal) return 'other';
  if (inRule(rules?.final, normal)) return 'final';
  if (inRule(rules?.advance, normal)) return 'advance';
  if (finalNames.has(normal)) return 'final';
  if (advanceNames.has(normal)) return 'advance';
  if (backNames.has(normal)) return 'back';
  if (finalWord.test(normal)) return 'final';
  if (advanceWord.test(normal)) return 'ambiguous';
  return 'other';
}

export interface Button {
  /** The control's accessible name. */
  name: string;
  /** Where to find it again on the page (the snapshot numbers the buttons it saw). */
  index: number;
  disabled?: boolean;
}

export type Choice =
  | { kind: 'advance'; button: Button }
  | { kind: 'none' }
  | { kind: 'ambiguous'; options: string[] };

/** Whether a button would leave the page forward, plainly or by a half-match. */
export const goesForward = (button: Button): boolean => movesOn(button);

/** `goesForward` under a driver's own button names (R48). */
export const movesOn = (button: Button, rules?: ButtonRules): boolean =>
  ['advance', 'ambiguous'].includes(classifyButton(button.name, rules));

/**
 * The one button that leaves the page forward. Two different advance names, or any half-match,
 * is a question for the candidate; `chosen` is the candidate's earlier answer to that question,
 * honoured only on a page that asks it again, for one of its options. Saved answers are the
 * profile's, so a clear Next on another application's page wins over it. A name repeated (a top
 * and a bottom Next) is one.
 */
export function chooseAdvance(buttons: readonly Button[], chosen?: string, rules?: ButtonRules): Choice {
  const usable = buttons.filter((button) => !button.disabled);
  // The first of buttons sharing a name (the top one of a top and a bottom Next).
  const advance: Button[] = [];
  const unclear: Button[] = [];
  const seen = new Set<string>();
  for (const button of usable) {
    const kind = classifyButton(button.name, rules);
    const name = `${kind}:${normalizeName(button.name)}`;
    if ((kind !== 'advance' && kind !== 'ambiguous') || seen.has(name)) continue;
    seen.add(name);
    (kind === 'advance' ? advance : unclear).push(button);
  }
  if (advance.length === 1 && unclear.length === 0) return { kind: 'advance', button: advance[0]! };
  if (advance.length === 0 && unclear.length === 0) return { kind: 'none' };
  const picked = chosen === undefined ? undefined
    : [...advance, ...unclear].find((button) => normalizeName(button.name) === normalizeName(chosen));
  if (picked) return { kind: 'advance', button: picked };
  return { kind: 'ambiguous', options: [...advance, ...unclear].map((button) => button.name) };
}

/** The button that goes back one page, if there is exactly one kind of it. */
export function chooseBack(buttons: readonly Button[]): Button | undefined {
  return buttons.find((button) => !button.disabled && classifyButton(button.name) === 'back');
}
