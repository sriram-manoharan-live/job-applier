import { inflateRawSync } from 'node:zlib';

export const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 5000;

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ENCRYPTED = 0x1;
const TOO_BIG = 'This ZIP holds more data than a LinkedIn export should';

export class ExportError extends Error {}

export interface ExportFile { name: string; text: string }

/**
 * The `.csv` entries of a ZIP archive, read in memory: nothing is extracted, so an entry's name can never become a
 * path. Handles stored and deflated entries (all LinkedIn uses); anything else is refused with a reason.
 */
export function readZip(data: Buffer): ExportFile[] {
  const end = endOfCentralDirectory(data);
  const count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new ExportError('This ZIP uses ZIP64, which is not supported: unzip it and pass the folder');
  if (count > MAX_ENTRIES) throw new ExportError('This ZIP has too many entries');
  const files: ExportFile[] = [];
  let total = 0;
  for (let entry = 0; entry < count; entry++) {
    if (offset + CENTRAL_SIZE > data.length || data.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new ExportError('This ZIP is damaged');
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const compressed = data.readUInt32LE(offset + 20);
    const nameLength = data.readUInt16LE(offset + 28);
    const next = offset + CENTRAL_SIZE + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
    const local = data.readUInt32LE(offset + 42);
    const name = data.toString('utf8', offset + CENTRAL_SIZE, offset + CENTRAL_SIZE + nameLength);
    offset = next;
    if (!name.toLowerCase().endsWith('.csv')) continue;
    if (flags & ENCRYPTED) throw new ExportError('This ZIP is encrypted: unzip it and pass the folder');
    const content = inflate(data, { local, method, compressed });
    if ((total += content.length) > MAX_TOTAL_BYTES) throw new ExportError(TOO_BIG);
    files.push({ name, text: content.toString('utf8') });
  }
  return files;
}

function endOfCentralDirectory(data: Buffer): number {
  const lowest = Math.max(0, data.length - END_SIZE - MAX_COMMENT);
  for (let at = data.length - END_SIZE; at >= lowest; at--) {
    if (data.readUInt32LE(at) === END_SIGNATURE) return at;
  }
  throw new ExportError('This file is not a ZIP archive');
}

function inflate(data: Buffer, entry: { local: number; method: number; compressed: number }): Buffer {
  const { local, method, compressed } = entry;
  if (local + LOCAL_SIZE > data.length || data.readUInt32LE(local) !== LOCAL_SIGNATURE) throw new ExportError('This ZIP is damaged');
  const start = local + LOCAL_SIZE + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
  if (start + compressed > data.length) throw new ExportError('This ZIP is damaged');
  const body = data.subarray(start, start + compressed);
  if (method === 0) {
    if (body.length > MAX_ENTRY_BYTES) throw new ExportError(TOO_BIG);
    return body;
  }
  if (method !== 8) throw new ExportError('This ZIP uses a compression method that is not supported: unzip it and pass the folder');
  try {
    // Inflating stops at the cap, so a small archive that expands enormously cannot exhaust memory.
    return inflateRawSync(body, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch (error) {
    throw new ExportError((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? TOO_BIG : 'This ZIP is damaged');
  }
}
