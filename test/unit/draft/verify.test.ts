import { describe, expect, it } from 'vitest';
import { REASONS, verifyDraft } from '../../../src/draft/verify.ts';
import { draftJsonSchema } from '../../../src/draft/schema.ts';
import type { PendingQuestion } from '../../../src/types.ts';
import { grounded } from '../../support/llm.ts';
import { Q } from './fixture.ts';

const sources = {
  profile: 'experience[0].company: Northwind Example\nskills: Go, TypeScript, Kubernetes',
  resume: 'Quinn Fixture — Led the Go platform team at Northwind Example',
};

describe('[R46] checking a drafted answer', () => {
  it('keeps a grounded answer with its verified quote', async () => {
    const checked = await verifyDraft(Q.languages, grounded('Go and TypeScript', 'profile', 'skills: Go, TypeScript'), sources);
    expect(checked).toEqual({ status: 'drafted', answer: 'Go and TypeScript', confidence: 'high', sources: [{ kind: 'profile', quote: 'skills: Go, TypeScript' }], reason: 'Stated in your sources' });
  });

  it('matches quotes across case, spacing and dash differences, and drops duplicates and fabricated ones', async () => {
    const raw = grounded('Go', 'resume', 'quinn fixture - led the  GO platform team', {
      sources: [
        { kind: 'resume', quote: 'quinn fixture - led the  GO platform team' },
        { kind: 'resume', quote: 'quinn fixture - led the  GO platform team' },
        { kind: 'resume', quote: 'Led the Rust platform team' },
        { kind: 'linkedin', quote: 'Led the Go platform team' },
        { kind: 'profile', quote: 'Go' },
      ],
    });
    expect((await verifyDraft(Q.languages, raw, sources)).sources).toEqual([{ kind: 'resume', quote: 'quinn fixture - led the  GO platform team' }]);
  });

  it('hands to the candidate an answer no quote backs, a quote from the wrong source, or one that is too short', async () => {
    expect(await verifyDraft(Q.languages, grounded('Rust', 'resume', 'Led the Rust team'), sources)).toMatchObject({ status: 'needs-candidate', reason: REASONS.ungrounded, sources: [] });
    expect((await verifyDraft(Q.languages, grounded('Go', 'resume', 'skills: Go, TypeScript'), sources)).status).toBe('needs-candidate');
    expect((await verifyDraft(Q.languages, grounded('Go', 'profile', 'Go'), sources)).reason).toBe(REASONS.ungrounded);
  });

  it('requires an option to be exactly one of the field\'s options', async () => {
    const yes = await verifyDraft(Q.kubernetes, grounded('Yes', 'profile', 'Kubernetes', { option: 'Yes' }), sources);
    expect(yes).toMatchObject({ status: 'drafted', answer: 'Yes' });
    // Without `option`, the answer itself must be one.
    expect((await verifyDraft(Q.kubernetes, grounded('No', 'profile', 'Kubernetes'), sources)).answer).toBe('No');
    for (const option of ['yes', 'Definitely', 'Yes, 5 years']) {
      expect(await verifyDraft(Q.kubernetes, grounded(option, 'profile', 'Kubernetes', { option }), sources)).toMatchObject({ status: 'needs-candidate', reason: REASONS.notAnOption });
    }
  });

  it('takes each line of a multi-select answer as one option, all of which must exist', async () => {
    const multi: PendingQuestion = { key: 'stack', label: 'Stack', type: 'multiselect', options: ['Go', 'TypeScript', 'Java'], required: true };
    expect((await verifyDraft(multi, grounded('Go\nTypeScript\n', 'profile', 'skills: Go, TypeScript'), sources)).answer).toEqual(['Go', 'TypeScript']);
    expect((await verifyDraft(multi, grounded('Go\nRust', 'profile', 'skills: Go, TypeScript'), sources)).reason).toBe(REASONS.notAnOption);
    expect((await verifyDraft(multi, grounded('', 'profile', 'skills: Go, TypeScript'), sources)).reason).toBe(REASONS.notAnOption);
  });

  it('runs the field\'s own rules: a yes/no checkbox, a date, an empty answer', async () => {
    const box: PendingQuestion = { key: 'k8s', label: 'Kubernetes?', type: 'checkbox', required: true };
    expect((await verifyDraft(box, grounded('yes', 'profile', 'Kubernetes'), sources)).answer).toBe(true);
    expect((await verifyDraft(box, grounded('maybe', 'profile', 'Kubernetes'), sources)).reason).toBe(REASONS.invalid);
    const date: PendingQuestion = { key: 'start', label: 'Start date', type: 'date', required: true };
    expect((await verifyDraft(date, grounded('March 2019', 'profile', 'Northwind'), sources)).reason).toBe(REASONS.invalid);
    const optional: PendingQuestion = { ...Q.why };
    expect((await verifyDraft(optional, grounded('  ', 'profile', 'Northwind'), sources)).reason).toBe(REASONS.invalid);
  });

  it('never offers a low-confidence draft, honours the model\'s own "needs you", and rejects malformed output', async () => {
    expect(await verifyDraft(Q.languages, grounded('Go', 'profile', 'skills: Go', { confidence: 'low' }), sources)).toMatchObject({ status: 'needs-candidate', reason: REASONS.lowConfidence, confidence: 'low' });
    expect(await verifyDraft(Q.languages, { ...grounded('', 'profile', 'x'), needsCandidate: true, reason: 'Not\u0007 stated' }, sources)).toMatchObject({ status: 'needs-candidate', reason: 'Not  stated' });
    expect((await verifyDraft(Q.languages, { ...grounded('', 'profile', 'x'), needsCandidate: true, reason: '' }, sources)).reason).toBe(REASONS.declined);
    expect((await verifyDraft(Q.languages, { answer: 'Go' }, sources)).reason).toBe(REASONS.unusable);
    expect((await verifyDraft(Q.languages, { ...grounded('Go', 'profile', 'skills: Go'), extra: 1 }, sources)).reason).toBe(REASONS.unusable);
    expect((await verifyDraft(Q.languages, grounded('Go', 'profile', 'skills: Go', { confidence: 'certain' }), sources)).reason).toBe(REASONS.unusable);
  });

  it('caps the model\'s reason, and the JSON schema is strict for structured output', async () => {
    const checked = await verifyDraft(Q.languages, grounded('Go', 'profile', 'skills: Go', { reason: 'r'.repeat(900) }), sources);
    expect(checked.reason).toHaveLength(300);
    const schema = draftJsonSchema();
    expect(schema['additionalProperties']).toBe(false);
    expect(schema['required']).toEqual(['answer', 'option', 'confidence', 'sources', 'needsCandidate', 'reason']);
  });
});
