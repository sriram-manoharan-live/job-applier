import { defineDriver, submitButton } from '../kit/define.ts';
import { taleoSpec } from '../oracle/spec.ts';
import { createSubmitter } from '../submit.ts';

export default defineDriver(taleoSpec, {
  submitApplication: createSubmitter(submitButton),
  verificationEmail: { codePattern: /^Your verification code is (\d{6})\.$/i },
});
