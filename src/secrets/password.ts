import { randomInt } from 'node:crypto';

const LENGTH = 20;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$&*+-=?_';

/** `length`: shorter for an ATS that caps passwords (SuccessFactors takes 18 at most); never under 12. */
export function generateTenantPassword(length = LENGTH): string {
  if (!Number.isInteger(length) || length < 12) throw new RangeError('A tenant password is at least 12 characters');
  // Reject whole candidates to keep the distribution uniform over valid passwords.
  for (;;) {
    let password = '';
    for (let index = 0; index < length; index++) {
      password += ALPHABET.charAt(randomInt(ALPHABET.length));
    }
    if (/[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) &&
        /[^A-Za-z0-9]/.test(password)) {
      return password;
    }
  }
}
