import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ifPresent } from '../state/files.ts';
import type { AtsDriver, AtsName } from '../types.ts';

const driversDirectory = path.dirname(fileURLToPath(import.meta.url));
const functions = ['matches', 'confirm', 'steps'] as const;
const lists = ['dangerousActions', 'verificationSenders'] as const;

function isDriver(value: unknown, ats: string): value is AtsDriver {
  if (typeof value !== 'object' || value === null) return false;
  const driver = value as Record<string, unknown>;
  return driver['ats'] === ats && functions.every((key) => typeof driver[key] === 'function') &&
    lists.every((key) => Array.isArray(driver[key]));
}

/**
 * Loads `<directory>/<ats>/index.ts`, which default-exports an `AtsDriver` named after its
 * directory. A directory without an entry point is a driver not written yet: `undefined`.
 * Only the one driver is imported, so a broken driver cannot stop runs on other systems.
 */
export async function loadDriver(ats: string, directory: string = driversDirectory): Promise<AtsDriver | undefined> {
  const file = path.join(directory, ats, 'index.ts');
  if (!await ifPresent(stat(file))) return undefined;
  const { default: driver } = await import(/* @vite-ignore */ pathToFileURL(file).href) as { default?: unknown };
  if (!isDriver(driver, ats)) throw new Error(`Invalid driver: ${ats}`);
  return driver;
}

/**
 * Discovers every `<directory>/<ats>/index.ts`. There is no central list: adding a driver is adding
 * its directory. Validating them all at once is for tests, so a broken driver fails CI.
 */
export async function loadDrivers(directory: string = driversDirectory): Promise<Map<AtsName, AtsDriver>> {
  const drivers = new Map<AtsName, AtsDriver>();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const driver = await loadDriver(entry.name, directory);
    if (driver) drivers.set(driver.ats, driver);
  }
  return drivers;
}
