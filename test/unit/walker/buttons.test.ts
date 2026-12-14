import { describe, expect, it } from 'vitest';
import { chooseAdvance, chooseBack, goesForward, classifyButton, normalizeName, type Button } from '../../../src/engine/walker/buttons.ts';

describe('[R47] button classification', () => {
  it.each([
    'Next', 'Continue', 'Save and Continue', 'Save & Continue', 'Proceed', 'Review', 'Next ›', 'NEXT →',
    'Weiter', 'Fortfahren', 'Nächster Schritt', 'Suivant', 'Continuer', 'Étape suivante', 'Siguiente', 'Continuar',
    'Avanti', 'Volgende', 'Próximo', 'Dalej', 'Następny',
  ])('advance: %s', (name) => {
    expect(classifyButton(name)).toBe('advance');
  });

  it.each([
    'Submit', 'Submit Application', 'Apply', 'Apply now', 'Send', 'Send application', 'Finish', 'Complete',
    'Absenden', 'Bewerben', 'Abschließen', 'Envoyer', 'Soumettre', 'Postuler', 'Enviar', 'Invia', 'Verzenden', 'Wyślij',
    // A sending word wins over an advancing one, and a longer name that sends is still final.
    'Continue and submit', 'Apply for this job', 'Send verification code',
  ])('final: %s', (name) => {
    expect(classifyButton(name)).toBe('final');
  });

  it.each(['Back', 'Previous', 'Zurück', 'Précédent', 'Retour', 'Anterior', 'Atrás', 'Indietro', 'Terug', 'Voltar'])('back: %s', (name) => {
    expect(classifyButton(name)).toBe('back');
  });

  it.each(['Continue to partner site', 'Next job', 'Weiter zur Startseite', 'Proceed to payment'])('ambiguous: %s', (name) => {
    expect(classifyButton(name)).toBe('ambiguous');
  });

  it.each(['Add employer', 'Upload File', 'Save draft', 'Save and exit', 'Attach', 'Yes', '', '  ', '→'])('other: "%s"', (name) => {
    expect(classifyButton(name)).toBe('other');
  });

  it('normalizes case, accents, punctuation and ampersands', () => {
    expect(normalizeName('  Save &  Continue → ')).toBe('save and continue');
    expect(normalizeName('Zurück')).toBe('zuruck');
    expect(normalizeName('Abschließen')).toBe('abschliessen');
  });
});

const buttons = (...names: (string | [string, boolean])[]): Button[] => names.map((entry, index) =>
  typeof entry === 'string' ? { name: entry, index } : { name: entry[0], index, disabled: entry[1] });

describe('[R47] choosing the way forward', () => {
  it('takes the one advance button, ignoring others, a repeat of it and disabled ones', () => {
    expect(chooseAdvance(buttons('Back', 'Add employer', 'Next', 'Next', ['Continue', true]))).toEqual({
      kind: 'advance', button: { name: 'Next', index: 2 },
    });
  });

  it('has no way forward on a page of final, back and other buttons', () => {
    expect(chooseAdvance(buttons('Back', 'Submit application', 'Attach'))).toEqual({ kind: 'none' });
  });

  it('asks when two advance names or a half-match compete', () => {
    expect(chooseAdvance(buttons('Next', 'Continue'))).toEqual({ kind: 'ambiguous', options: ['Next', 'Continue'] });
    expect(chooseAdvance(buttons('Next', 'Continue to partner site'))).toEqual({
      kind: 'ambiguous', options: ['Next', 'Continue to partner site'],
    });
    expect(chooseAdvance(buttons('Proceed to payment'))).toEqual({ kind: 'ambiguous', options: ['Proceed to payment'] });
  });

  it("follows the candidate's pick, but never to a final or back button", () => {
    expect(chooseAdvance(buttons('Next', 'Continue to partner site'), 'continue to partner site')).toEqual({
      kind: 'advance', button: { name: 'Continue to partner site', index: 1 },
    });
    expect(chooseAdvance(buttons('Next', 'Submit'), 'Submit')).toEqual({ kind: 'advance', button: { name: 'Next', index: 0 } });
    expect(chooseAdvance(buttons('Back', 'Weiter', 'Continue'), 'Back')).toEqual({ kind: 'ambiguous', options: ['Weiter', 'Continue'] });
    expect(chooseAdvance(buttons('Next'), 'Gone')).toEqual({ kind: 'advance', button: { name: 'Next', index: 0 } });
  });

  it('uses a saved pick only where the page asks again and offers it, so a clear Next wins', () => {
    expect(chooseAdvance(buttons('Next', 'Save and continue later'), 'Save and continue later')).toEqual({
      kind: 'advance', button: { name: 'Save and continue later', index: 1 },
    });
    expect(chooseAdvance(buttons('Next', 'Save draft'), 'Save draft')).toEqual({ kind: 'advance', button: { name: 'Next', index: 0 } });
    expect(chooseAdvance(buttons('Next', 'Continue'), 'Proceed')).toEqual({ kind: 'ambiguous', options: ['Next', 'Continue'] });
    expect(chooseAdvance(buttons('Submit'), 'Submit')).toEqual({ kind: 'none' });
  });

  it('tells which buttons go forward', () => {
    expect(buttons('Next', 'Continue to partner site', 'Submit', 'Back').map(goesForward)).toEqual([true, true, false, false]);
  });

  it('finds the back button, unless it is disabled', () => {
    expect(chooseBack(buttons('Next', 'Zurück'))).toEqual({ name: 'Zurück', index: 1 });
    expect(chooseBack(buttons('Next', ['Back', true]))).toBeUndefined();
  });
});

describe('[R48] a driver spec\'s own button names', () => {
  const rules = { advance: ['Onward ›'], final: ['Lodge it', 'Next'] };

  it('go before the shared tables, final first', () => {
    expect(classifyButton('onward', rules)).toBe('advance');
    expect(classifyButton('Lodge it', rules)).toBe('final');
    // A driver can say its "Next" sends the application.
    expect(classifyButton('Next', rules)).toBe('final');
    expect(classifyButton('Continue', rules)).toBe('advance');
    expect(classifyButton('Onward', {})).toBe('other');
  });

  it('choose the way forward', () => {
    const buttons: Button[] = [{ name: 'Onward ›', index: 0 }, { name: 'Lodge it', index: 1 }];
    expect(chooseAdvance(buttons, undefined, rules)).toEqual({ kind: 'advance', button: buttons[0] });
    expect(chooseAdvance(buttons)).toEqual({ kind: 'none' });
  });
});
