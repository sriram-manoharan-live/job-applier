import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: string | Buffer;
  /** `deflate` (default) or `store`; any other number is written as the method id, with the data as it is. */
  method?: 'deflate' | 'store' | number;
  /** General-purpose flag bits, e.g. 1 for encrypted. */
  flags?: number;
}

/** A ZIP archive, built the way LinkedIn's is (no ZIP64, no encryption unless a test asks). */
export function buildZip(entries: readonly ZipEntry[], comment = ''): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.from(entry.data);
    const method = entry.method ?? 'deflate';
    const id = method === 'deflate' ? 8 : method === 'store' ? 0 : method;
    const body = method === 'deflate' ? deflateRawSync(raw) : raw;
    const name = Buffer.from(entry.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(id, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    local.copy(header, 8, 6, 30); // flags, method, time, date, crc, sizes, name length, extra length
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(header, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...parts, directory, end, Buffer.from(comment)]);
}

/** The files under `directory` (any depth) as ZIP entries, named by their relative path. */
export async function zipOfDirectory(directory: string): Promise<Buffer> {
  const entries: ZipEntry[] = [];
  for (const file of await readdir(directory, { recursive: true })) {
    if (file.endsWith('.csv')) entries.push({ name: file, data: await readFile(path.join(directory, file)) });
  }
  return buildZip(entries);
}
