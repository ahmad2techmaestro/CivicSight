import { HttpError } from '../../utils/errors.js';

const MAX_ROWS = 500, MAX_COLS = 30, MAX_CELL = 500;
/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
function csv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += c; }
    else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
    if (rows.length > MAX_ROWS + 1) break;
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some((x) => x !== '')) rows.push(row); }
  return rows;
}
/** Accepts CSV (header row) or a JSON array of flat objects. Rejects binary content, oversize tables and nested values. */
export function parseTable(buf: Buffer, filename: string): Record<string, string | number | boolean | null>[] {
  if (buf.includes(0)) throw new HttpError(415, 'File is not text (CSV or JSON expected)', 'UNSUPPORTED_MEDIA');
  const text = buf.toString('utf8').replace(/^﻿/, '');
  let out: Record<string, any>[];
  if (/\.json$/i.test(filename) || text.trimStart().startsWith('[')) {
    let j: unknown; try { j = JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON', 'BAD_REQUEST'); }
    if (!Array.isArray(j) || !j.every((r) => r && typeof r === 'object' && !Array.isArray(r))) throw new HttpError(400, 'JSON must be an array of objects', 'BAD_REQUEST');
    out = j as Record<string, any>[];
  } else if (/\.csv$/i.test(filename)) {
    const rows = csv(text); if (rows.length < 2) throw new HttpError(400, 'CSV needs a header row and at least one data row', 'BAD_REQUEST');
    const head = rows[0].map((h) => h.trim()); if (head.some((h) => !h) || new Set(head).size !== head.length) throw new HttpError(400, 'CSV header names must be non-empty and unique', 'BAD_REQUEST');
    out = rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  } else throw new HttpError(415, 'Only .csv and .json files are accepted', 'UNSUPPORTED_MEDIA');
  if (!out.length) throw new HttpError(400, 'File contains no rows', 'BAD_REQUEST');
  if (out.length > MAX_ROWS) throw new HttpError(413, `Too many rows (max ${MAX_ROWS})`, 'TOO_LARGE');
  return out.map((r) => {
    const keys = Object.keys(r); if (keys.length > MAX_COLS) throw new HttpError(413, `Too many columns (max ${MAX_COLS})`, 'TOO_LARGE');
    const o: Record<string, any> = {};
    for (const k of keys) {
      if (k.startsWith('$') || k.includes('.')) throw new HttpError(400, `Column name "${k.slice(0, 40)}" is not allowed ($ or . in name)`, 'BAD_REQUEST');
      const v = r[k]; if (v !== null && typeof v === 'object') throw new HttpError(400, 'Nested values are not supported; flatten the data first', 'BAD_REQUEST');
      o[k] = typeof v === 'string' ? v.slice(0, MAX_CELL) : v;
    }
    return o;
  });
}
