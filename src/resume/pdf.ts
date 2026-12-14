import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;

/** A resume that could not be read. The message is fixed: it never quotes the file or the PDF library's text. */
export class ResumeError extends Error {
  override name = 'ResumeError';
}

export interface PdfText { text: string; pages: number }

/** The text layer of a PDF, in memory only. Encrypted, damaged, oversize and image-only files are refused. */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new ResumeError(`The resume is larger than ${MAX_PDF_BYTES / 1024 / 1024} MiB`);
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new ResumeError('The resume is not a PDF file');
  let result: { totalPages: number; text: string };
  try {
    // unpdf takes ownership of the buffer it is given, so it gets a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > MAX_PDF_PAGES) throw new ResumeError(`The resume has more than ${MAX_PDF_PAGES} pages`);
    result = await extractText(pdf, { mergePages: true });
  } catch (error) {
    if (error instanceof ResumeError) throw error;
    throw new ResumeError('The resume PDF could not be read (it may be damaged or password-protected)');
  }
  if (!result.text.trim()) throw new ResumeError('The resume PDF has no text to read (a scanned image is not supported)');
  return { text: result.text, pages: result.totalPages };
}
