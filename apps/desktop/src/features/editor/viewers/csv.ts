// SPDX-License-Identifier: GPL-3.0-or-later
/** Parsing delimited text (CSV, TSV…) as RFC 4180 describes it: quoted fields, "" escapes. */

/** Where a row is in the text: its fields' `[start, end)` offsets and the row's own span. */
export interface RowSpan {
  fields: [number, number][];
  start: number;
  /** End of the row, including its line break. */
  end: number;
}

/** Rows of fields with their positions in `text`; stops after `maxRows` rows. */
export function parseWithSpans(
  text: string,
  sep: string,
  maxRows = 200_000,
): { rows: string[][]; spans: RowSpan[] } {
  const rows: string[][] = [];
  const spans: RowSpan[] = [];
  let row: string[] = [];
  let fields: [number, number][] = [];
  let field = '';
  let fieldStart = 0;
  let rowStart = 0;
  let quoted = false;
  let i = 0;
  const n = text.length;
  const endField = (at: number) => {
    row.push(field);
    fields.push([fieldStart, at]);
    field = '';
  };
  while (i < n) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '' && i === fieldStart) {
      quoted = true;
      i++;
      continue;
    }
    if (c === sep) {
      endField(i);
      i++;
      fieldStart = i;
      continue;
    }
    if (c === '\r' || c === '\n') {
      endField(i);
      const next = i + (c === '\r' && text[i + 1] === '\n' ? 2 : 1);
      rows.push(row);
      spans.push({ fields, start: rowStart, end: next });
      row = [];
      fields = [];
      if (rows.length >= maxRows) return { rows, spans };
      i = next;
      fieldStart = i;
      rowStart = i;
      continue;
    }
    field += c;
    i++;
  }
  if (field !== '' || row.length > 0 || fieldStart < n) {
    endField(n);
    rows.push(row);
    spans.push({ fields, start: rowStart, end: n });
  }
  return { rows, spans };
}

/** Rows of fields; stops after `maxRows` rows. */
export function parseDelimited(text: string, sep: string, maxRows = 200_000): string[][] {
  return parseWithSpans(text, sep, maxRows).rows;
}

/** A field as it is written: quoted when it holds the separator, quotes, line breaks or
 * leading or trailing spaces. */
export function encodeField(value: string, sep: string): string {
  return value.includes(sep) || /["\r\n]|^\s|\s$/.test(value)
    ? `"${value.replace(/"/g, '""')}"`
    : value;
}

/** Compares cells numerically when both are numbers, as text otherwise. */
export function compareCells(a: string, b: string): number {
  const x = Number(a.replace(/,/g, ''));
  const y = Number(b.replace(/,/g, ''));
  if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}
