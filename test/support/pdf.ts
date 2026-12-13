/** A tiny PDF writer for tests: pages of Helvetica text lines, with a computed xref. Fictional content only. */
const escapeText = (line: string): string => line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export function syntheticPdf(pages: string[][]): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  const first = 4;
  add(`<< /Type /Pages /Kids [${pages.map((_, index) => `${first + index * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  for (const [index, lines] of pages.entries()) {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${first + index * 2 + 1} 0 R >>`);
    const stream = `BT /F1 11 Tf 14 TL 50 740 Td ${lines.map((line) => `(${escapeText(line)}) Tj T*`).join(' ')} ET`;
    add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** The synthetic resume the resume tests read: a fictional person, `@example.test` mail, a 555-01xx number. */
export const RESUME_LINES = [
  'Avery Example',
  'avery.example@example.test | 212-555-0188 | Brooklyn, NY',
  'github.com/avery-example',
  'Summary',
  'Platform engineer who builds reliable backend systems.',
  'Experience',
  'Staff Engineer, Initech Example - Jan 2021 to Present',
  'Built the billing pipeline and mentored five engineers.',
  'Software Engineer, Globex Example - Jun 2017 to Dec 2020',
  'Education',
  'B.S. Computer Science, Example State University, 2013 - 2017',
  'Skills: TypeScript, Distributed Systems, Kubernetes',
];

export const syntheticResume = (): Buffer => syntheticPdf([RESUME_LINES]);
