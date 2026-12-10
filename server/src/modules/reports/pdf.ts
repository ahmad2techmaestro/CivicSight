import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

const req = createRequire(import.meta.url);
const font = (pkg: string, f: string) => { try { return req.resolve(`@fontsource/${pkg}/files/${f}`); } catch { return null; } };
const FONTS = { L: font('noto-sans', 'noto-sans-latin-400-normal.woff'), LB: font('noto-sans', 'noto-sans-latin-700-normal.woff'), D: font('noto-sans-devanagari', 'noto-sans-devanagari-devanagari-400-normal.woff'), DB: font('noto-sans-devanagari', 'noto-sans-devanagari-devanagari-700-normal.woff') };
const DEV = /[\u0900-\u097F\u200C\u200D]/;

const C = { ink: '#0f172a', muted: '#64748b', line: '#cbd5e1', accent: '#0369a1' };
export type Section = { heading: string; note?: string; items?: { tag?: string; text: string }[]; rows?: string[][]; header?: string[]; empty?: string };

/** Minimal, dependency-light PDF builder (PDFKit, built-in Helvetica). No remote resources are fetched. */
export function buildPdf(opts: { title: string; subtitle?: string; meta: [string, string][]; banner?: string; sections: Section[]; footer: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 64, left: 50, right: 50 }, bufferPages: true, info: { Title: opts.title, Author: 'CivicSight AI', Creator: 'CivicSight AI' } });
    const have = !!(FONTS.L && FONTS.LB && FONTS.D && FONTS.DB);
    if (have) { doc.registerFont('L', FONTS.L!); doc.registerFont('LB', FONTS.LB!); doc.registerFont('D', FONTS.D!); doc.registerFont('DB', FONTS.DB!); }
    const reg = have ? 'L' : 'Helvetica', bold = have ? 'LB' : 'Helvetica-Bold';
    // Latin text uses Noto Sans; runs containing Devanagari switch to Noto Sans Devanagari (shaped by fontkit).
    const runs = (str: string) => (have ? str.match(/[\u0900-\u097F\u200C\u200D]+(?:[ \u0900-\u097F\u200C\u200D]*[\u0900-\u097F])?|[^\u0900-\u097F\u200C\u200D]+/g) ?? [str] : [str]);
    const rich = (str: string, isBold: boolean, x: number | undefined, y: number | undefined, o: any, cont = false) => {
      const rs = runs(str); const base = isBold ? bold : reg;
      rs.forEach((r, i) => { doc.font(have && DEV.test(r) ? (isBold ? 'DB' : 'D') : base); const last = i === rs.length - 1; const opts = { ...o, continued: last ? cont : true }; if (i === 0 && x !== undefined) doc.text(r, x, y, opts); else doc.text(r, opts); });
    };
    const bufs: Buffer[] = []; doc.on('data', (b) => bufs.push(b)); doc.on('end', () => resolve(Buffer.concat(bufs))); doc.on('error', reject);
    const W = doc.page.width - 100;
    const hgt = (str: string, width: number, size: number, b = false) => { doc.fontSize(size).font(have && DEV.test(str) ? (b ? 'DB' : 'D') : (b ? bold : reg)); return doc.heightOfString(str, { width }); };
    doc.fillColor(C.accent).fontSize(9); rich('CIVICSIGHT AI', true, undefined, undefined, { characterSpacing: 2 });
    doc.moveDown(0.3).fillColor(C.ink).fontSize(20); rich(opts.title, true, undefined, undefined, {});
    if (opts.subtitle) { doc.moveDown(0.2).fontSize(11).fillColor(C.muted); rich(opts.subtitle, false, undefined, undefined, {}); }
    doc.moveDown(0.6).fontSize(9).fillColor(C.muted);
    for (const [k, v] of opts.meta) { rich(`${k}: `, true, 50, undefined, {}, true); rich(v, false, undefined, undefined, {}); }
    if (opts.banner) { doc.moveDown(0.6); const y = doc.y; const h = hgt(opts.banner, W - 16, 9) + 12; doc.rect(50, y, W, h).fill('#f1f5f9'); doc.fillColor(C.ink).fontSize(9); rich(opts.banner, false, 58, y + 6, { width: W - 16 }); doc.y = y + h; }
    for (const s of opts.sections) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.moveDown(0.9).fontSize(13).fillColor(C.ink); rich(s.heading, true, 50, undefined, {});
      doc.moveTo(50, doc.y + 2).lineTo(50 + W, doc.y + 2).strokeColor(C.line).lineWidth(0.5).stroke(); doc.moveDown(0.5);
      if (s.note) { doc.fontSize(8.5).fillColor(C.muted); rich(s.note, false, 50, undefined, { width: W }); doc.moveDown(0.3); }
      if (s.rows) {
        const header = s.header ?? []; const cols = header.length || s.rows[0]?.length || 1; const cw = W / cols;
        const row = (cells: string[], b = false) => { const h = Math.max(...cells.map((c) => hgt(c, cw - 6, 8.5, b))) + 6; if (doc.y + h > doc.page.height - 70) doc.addPage(); const y = doc.y; cells.forEach((c, i) => { doc.fontSize(8.5).fillColor(C.ink); rich(c, b, 50 + i * cw + 2, y + 3, { width: cw - 6 }); }); doc.y = y + h; doc.moveTo(50, doc.y).lineTo(50 + W, doc.y).strokeColor(C.line).lineWidth(0.3).stroke(); };
        if (header.length) row(header, true); for (const r of s.rows) row(r);
        if (!s.rows.length) { doc.fontSize(9).fillColor(C.muted); rich(s.empty ?? 'None.', false, 50, undefined, {}); }
      } else if (s.items?.length) {
        for (const it of s.items) { if (doc.y > doc.page.height - 90) doc.addPage(); doc.fontSize(9.5).fillColor(C.ink); if (it.tag) rich(`[${it.tag}] `, true, 50, undefined, { width: W }, true); rich(it.text, false, it.tag ? undefined : 50, undefined, { width: W }); doc.moveDown(0.35); }
      } else { doc.fontSize(9).fillColor(C.muted); rich(s.empty ?? 'None.', false, 50, undefined, {}); }
    }
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) { doc.switchToPage(range.start + i); doc.fontSize(7.5).fillColor(C.muted); rich(`${opts.footer}  ·  Page ${i + 1} of ${range.count}`, false, 50, doc.page.height - 44, { width: W, align: 'center', lineBreak: false }); }
    doc.end();
  });
}
