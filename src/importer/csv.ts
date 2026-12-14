/** Header text compared loosely: `Company Name`, `company_name` and `COMPANY-NAME` are one header. */
export const normalizeHeader = (header: string): string => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/** RFC 4180 rows: quotes, doubled quotes, CRLF or LF, line breaks inside quotes. A leading BOM is dropped. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let started = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') { cell += '"'; index++; }
      else quoted = false;
      continue;
    }
    if (char === '"' && cell === '') { quoted = true; started = true; continue; }
    if (char === ',') { row.push(cell); cell = ''; started = true; continue; }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      if (started || cell !== '') rows.push([...row, cell]);
      row = []; cell = ''; started = false;
      continue;
    }
    cell += char;
  }
  if (started || cell !== '') rows.push([...row, cell]);
  return rows;
}

/**
 * The records of one export file, keyed by normalized header. LinkedIn sometimes puts notes above the header, so the
 * header is the first row with a column in `known`; a file with none of them has no records.
 */
export function readRecords(text: string, known: ReadonlySet<string>): Record<string, string>[] {
  const rows = parseCsv(text);
  const headerAt = rows.findIndex((row) => row.some((cell) => known.has(normalizeHeader(cell))));
  if (headerAt < 0) return [];
  const headers = rows[headerAt]!.map(normalizeHeader);
  return rows.slice(headerAt + 1)
    .filter((row) => row.some((cell) => cell.trim() !== ''))
    .map((row) => Object.fromEntries(headers.map((header, column) => [header, (row[column] ?? '').trim()])));
}
