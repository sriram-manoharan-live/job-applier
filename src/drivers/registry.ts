import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
 * Discovers `<directory>/<ats>/index.ts`, each default-exporting an `AtsDriver` named after its
 * directory. There is no central list: adding a driver is adding its directory.
 */
export async function loadDrivers(directory: string = driversDirectory): Promise<Map<AtsName, AtsDriver>> {
  const drivers = new Map<AtsName, AtsDriver>();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(directory, entry.name, 'index.ts');
    // A directory without an entry point is a driver not written yet.
    if (!await stat(file).catch(() => undefined)) continue;
    const { default: driver } = await import(/* @vite-ignore */ pathToFileURL(file).href) as { default?: unknown };
    if (!isDriver(driver, entry.name)) throw new Error(`Invalid driver: ${entry.name}`);
    drivers.set(driver.ats, driver);
  }
  return drivers;
}
