// [R48] Frames that cannot be read count as showing nothing: in the generic driver's form finder
// and in the unknown-portal report.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { readFrames } from '../../../src/capture/report.ts';
import { findApplicationFrame } from '../../../src/drivers/generic/index.ts';

const gone = () => ({ url: () => 'https://x.example/gone', evaluate: vi.fn(async () => { throw new Error('Frame was detached'); }) });

describe('[R48] unreadable frames', () => {
  it('leaves a frame out of the form search when it cannot be read', async () => {
    const form = { url: () => 'https://x.example/form', evaluate: vi.fn(async () => ({ labelled: 3, contact: true, password: false })) };
    const page = { frames: () => [gone(), form] } as unknown as Page;
    expect(await findApplicationFrame(page)).toEqual({ kind: 'one', frame: form });
  });

  it('leaves a frame out of the report when it cannot be read, and a child frame with no fields', async () => {
    const snapshot = { buttons: [{ name: 'Next', index: 0 }, { name: '', index: 1 }], indicator: { text: '' } };
    const reads = (fields: unknown[]) => vi.fn()
      .mockResolvedValueOnce(snapshot).mockResolvedValueOnce(fields).mockResolvedValueOnce(false);
    const main = { url: () => 'https://x.example/', evaluate: reads([]) };
    const empty = { url: () => 'https://ads.example/', evaluate: reads([]) };
    const page = { frames: () => [main, gone(), empty], mainFrame: () => main } as unknown as Page;
    expect(await readFrames(page)).toEqual([{ url: 'https://x.example/', fields: [], buttons: ['Next'], indicator: '', wall: false }]);
  });
});
