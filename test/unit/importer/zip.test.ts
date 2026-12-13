import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { ExportError, MAX_ENTRY_BYTES, readZip } from '../../../src/importer/zip.ts';
import { buildZip } from '../../support/zip.ts';

describe('readZip', () => {
  it('reads stored and deflated CSV entries, skips the rest, and ignores a trailing comment', () => {
    const zip = buildZip([
      { name: 'Positions.csv', data: 'a,b\n1,2\n' },
      { name: 'Jobs/Saved Jobs.csv', data: 'x\n', method: 'store' },
      { name: 'media/photo.jpg', data: 'not csv' },
      { name: 'README.CSV', data: 'upper\n' },
    ], 'a comment');
    expect(readZip(zip)).toEqual([
      { name: 'Positions.csv', text: 'a,b\n1,2\n' },
      { name: 'Jobs/Saved Jobs.csv', text: 'x\n' },
      { name: 'README.CSV', text: 'upper\n' },
    ]);
  });

  it('refuses something that is not a ZIP', () => {
    expect(() => readZip(Buffer.from('plain text, not an archive'))).toThrow(new ExportError('This file is not a ZIP archive'));
  });

  it('refuses an encrypted entry and an unsupported compression method', () => {
    expect(() => readZip(buildZip([{ name: 'a.csv', data: 'x', flags: 1 }]))).toThrow(/encrypted/);
    expect(() => readZip(buildZip([{ name: 'a.csv', data: 'x', method: 12 }]))).toThrow(/compression method/);
  });

  it('refuses ZIP64 markers and too many entries', () => {
    const zip = buildZip([{ name: 'a.csv', data: 'x' }]);
    const end = zip.length - 22;
    const zip64 = Buffer.from(zip);
    zip64.writeUInt16LE(0xffff, end + 10);
    expect(() => readZip(zip64)).toThrow(/ZIP64/);
    const many = Buffer.from(zip);
    many.writeUInt16LE(6000, end + 10);
    expect(() => readZip(many)).toThrow(/too many entries/);
  });

  it('refuses a damaged directory or entry', () => {
    const zip = buildZip([{ name: 'a.csv', data: 'hello' }]);
    const end = zip.length - 22;
    const noDirectory = Buffer.from(zip);
    noDirectory.writeUInt32LE(0, noDirectory.readUInt32LE(end + 16));
    expect(() => readZip(noDirectory)).toThrow(/damaged/);
    const pastEnd = Buffer.from(zip);
    pastEnd.writeUInt32LE(zip.length, end + 16);
    expect(() => readZip(pastEnd)).toThrow(/damaged/);
    const noEntry = Buffer.from(zip);
    noEntry.writeUInt32LE(0, 0);
    expect(() => readZip(noEntry)).toThrow(/damaged/);
    const beyond = Buffer.from(zip);
    beyond.writeUInt32LE(zip.length, beyond.readUInt32LE(end + 16) + 42);
    expect(() => readZip(beyond)).toThrow(/damaged/);
    const short = Buffer.from(zip);
    short.writeUInt32LE(0xffff, short.readUInt32LE(end + 16) + 20);
    expect(() => readZip(short)).toThrow(/damaged/);
    // Bytes that are not deflate data.
    const garbage = buildZip([{ name: 'a.csv', data: 'zzzzzzzz', method: 'store' }]);
    garbage.writeUInt16LE(8, garbage.readUInt32LE(garbage.length - 6) + 10);
    expect(() => readZip(garbage)).toThrow(/damaged/);
  });

  it('refuses entries that expand beyond the caps', () => {
    const huge = deflateRawSync(Buffer.alloc(MAX_ENTRY_BYTES + 1));
    const entry = buildZip([{ name: 'a.csv', data: huge, method: 8 }]);
    expect(() => readZip(entry)).toThrow(/more data than a LinkedIn export/);
    expect(() => readZip(buildZip([{ name: 'a.csv', data: Buffer.alloc(MAX_ENTRY_BYTES + 1), method: 'store' }]))).toThrow(/more data/);
    // Each entry is under the per-entry cap; together they are over the total.
    const chunk = Buffer.alloc(MAX_ENTRY_BYTES, 'a');
    const entries = Array.from({ length: 6 }, (_, index) => ({ name: `${index}.csv`, data: chunk }));
    expect(() => readZip(buildZip(entries))).toThrow(/more data/);
  });
});
