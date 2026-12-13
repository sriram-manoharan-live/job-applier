import { describe, expect, it } from 'vitest';
import { extractPdfText, MAX_PDF_BYTES, MAX_PDF_PAGES, ResumeError } from '../../../src/resume/pdf.ts';
import { RESUME_LINES, syntheticPdf, syntheticResume } from '../../support/pdf.ts';

const reason = async (bytes: Uint8Array): Promise<string> => {
  const error = await extractPdfText(bytes).then(() => undefined, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(ResumeError);
  return (error as ResumeError).message;
};

describe('[R45] extractPdfText', () => {
  it('reads the text layer of a synthetic resume, in memory', async () => {
    const { text, pages } = await extractPdfText(syntheticResume());
    expect(pages).toBe(1);
    for (const line of RESUME_LINES) expect(text).toContain(line);
  });

  it('merges the pages of a longer resume', async () => {
    const { text, pages } = await extractPdfText(syntheticPdf([['Page one: Avery Example'], ['Page two: Initech Example (Staff \\ Engineer)']]));
    expect(pages).toBe(2);
    expect(text).toContain('Page one: Avery Example');
    expect(text).toContain('Page two: Initech Example (Staff \\ Engineer)');
  });

  it('refuses what is not a PDF, with a fixed message', async () => {
    expect(await reason(Buffer.from('Avery Example, plain text'))).toBe('The resume is not a PDF file');
  });

  it('refuses a file over the size cap without reading it', async () => {
    expect(await reason(Buffer.alloc(MAX_PDF_BYTES + 1))).toBe('The resume is larger than 10 MiB');
  });

  it('refuses a resume with too many pages', async () => {
    const many = syntheticPdf(Array.from({ length: MAX_PDF_PAGES + 1 }, (_, index) => [`Page ${index}`]));
    expect(await reason(many)).toBe('The resume has more than 100 pages');
  });

  it('refuses a damaged PDF without echoing the library error', async () => {
    const message = await reason(Buffer.from('%PDF-1.4\nAvery Example private text, not a real file\n'));
    expect(message).toBe('The resume PDF could not be read (it may be damaged or password-protected)');
    expect(message).not.toContain('Avery');
  });

  it('refuses a PDF with no text layer (a scan)', async () => {
    expect(await reason(syntheticPdf([[]]))).toBe('The resume PDF has no text to read (a scanned image is not supported)');
  });
});
