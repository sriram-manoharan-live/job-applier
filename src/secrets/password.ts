import { randomInt } from 'node:crypto';

const LENGTH = 20;
const SYMBOLS = '!#$&*+-=?_';
const ALPHABET = `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789${SYMBOLS}`;

export function generateTenantPassword(): string {
  // Reject whole candidates to keep the distribution uniform over valid passwords.
  for (;;) {
    let password = '';
    for (let index = 0; index < LENGTH; index++) {
      password += ALPHABET.charAt(randomInt(ALPHABET.length));
    }
    if (/[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) &&
        [...password].some((character) => SYMBOLS.includes(character))) {
      return password;
    }
  }
}
