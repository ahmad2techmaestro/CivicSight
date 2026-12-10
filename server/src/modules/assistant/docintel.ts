import { KnowledgeChunk } from '../../models/Knowledge.js';
import { tokenize } from '../knowledge/search.js';

const MONEY = /(?:₹|Rs\.?|INR|USD|\$|€)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:lakh|lakhs|crore|crores|million|billion|k))?/gi;
const DATE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?,?\s+\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4})\b/gi;
const MEASURE = /\b\d+(?:\.\d+)?\s?(?:mm|cm|km|kn|mpa|kg|tonnes?|m²|m2|m3|years?|days?|hours?|%|percent)\b/gi;
const STANDARD = /\b(?:IS|IRC|MoRTH|ASTM|ISO|BS|EN|AASHTO)[\s-]?\d{1,5}(?:[-:]\d+)*(?:\s?\(?(?:Part|Pt\.?)\s?\d+\)?)?/g;
const uniq = (a: string[]) => [...new Set(a.map((s) => s.trim()))];

/** Extractive analysis: sentences are quoted from the document, ranked by term frequency. Facts are found by pattern, not understood. */
export async function analyzeDoc(docId: string) {
  const chunks: any[] = await KnowledgeChunk.find({ doc: docId }).sort({ idx: 1 }).select('idx text').lean();
  if (!chunks.length) return null;
  const text = chunks.map((c) => c.text).join('\n\n');
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9(])/).map((s) => s.trim()).filter((s) => s.length >= 40 && s.length <= 400);
  const tf = new Map<string, number>(); for (const s of sentences) for (const t of new Set(tokenize(s))) tf.set(t, (tf.get(t) ?? 0) + 1);
  const scored = sentences.map((s, i) => { const toks = [...new Set(tokenize(s))]; const sc = toks.reduce((n, t) => n + Math.log(1 + (tf.get(t) ?? 0)), 0) / Math.sqrt(toks.length + 4); return { s, i, sc }; });
  const top = scored.slice().sort((a, b) => b.sc - a.sc).slice(0, 5).sort((a, b) => a.i - b.i);
  const headings = uniq(text.split('\n').map((l) => l.trim()).filter((l) => l.length >= 4 && l.length <= 80 && !/[.,;]$/.test(l) && (/^\d+(\.\d+)*[.)]?\s+\S/.test(l) || /^[A-Z][A-Z0-9 &/-]{3,}$/.test(l) || /:$/.test(l)))).slice(0, 15);
  const find = (re: RegExp) => { const m = uniq(text.match(re) ?? []); return { count: m.length, examples: m.slice(0, 8) }; };
  return { characters: text.length, passages: chunks.length, summary: top.map((x) => x.s), headings, facts: { dates: find(DATE), amounts: find(MONEY), measurements: find(MEASURE), standards: find(STANDARD) },
    method: 'Extractive: the summary sentences are quoted from the document and chosen by how many of its frequent terms they contain. Dates, amounts, measurements and standard references are matched by pattern. Nothing is paraphrased or inferred.' };
}
