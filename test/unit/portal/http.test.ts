import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { asObject, HttpError, readJson } from '../../../src/portal/http.ts';

const body = (chunks: string[], headers: Record<string, string> = {}) =>
  Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk))), { headers }) as unknown as IncomingMessage;

describe('readJson', () => {
  it('parses a JSON body', async () => {
    expect(await readJson(body(['{"a":', '1}']))).toEqual({ a: 1 });
  });

  it('refuses a body over the limit, by its declared length or as it streams', async () => {
    await expect(readJson(body(['{}'], { 'content-length': '20' }), 10)).rejects.toMatchObject({ status: 413 });
    await expect(readJson(body(['{"a":"', 'x'.repeat(20), '"}']), 10)).rejects.toMatchObject({ status: 413 });
  });

  it('refuses a body that is not JSON', async () => {
    await expect(readJson(body(['{'])) ).rejects.toEqual(new HttpError(400, 'Request body is not valid JSON'));
  });
});

describe('asObject', () => {
  it('accepts only a plain object', () => {
    expect(asObject({ a: 1 })).toEqual({ a: 1 });
    for (const value of [null, [], 'x', 1, undefined]) expect(() => asObject(value)).toThrow('must be a JSON object');
  });
});
