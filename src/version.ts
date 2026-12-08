import pkg from '../package.json' with { type: 'json' };

export const VERSION: string = pkg.version;

export function formatVersion(): string {
  return `apply ${VERSION}`;
}
