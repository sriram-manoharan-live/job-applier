import { defineDriver, submitButton } from '../kit/define.ts';
import { fusionSpec } from '../oracle/spec.ts';
import { createSubmitter } from '../submit.ts';

export default defineDriver(fusionSpec, {
  formNavigation: [fusionSpec.account.create],
  submitApplication: createSubmitter(submitButton),
  verificationEmail: { codePattern: /^Your one-time PIN is (\d{6})\.$/i },
});
