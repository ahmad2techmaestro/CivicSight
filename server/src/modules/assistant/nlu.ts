import type { Lang } from './i18n.js';
export type Plan = { tool: string; args: Record<string, unknown>; via: 'rules' | 'followup' };
export type Prev = { tool: string; args: Record<string, unknown> } | null | undefined;
const CATS: [string, RegExp][] = [['road', /roads?|highway|street(?!\s*light)|सड़क/i], ['bridge', /bridges?|पुल/i], ['drainage', /drain(age)?|sewer|नाली|नाला/i], ['streetlight', /street\s*-?lights?|lamp|streetlights?|बत्ती|लाइट/i], ['building', /buildings?|इमारत|भवन/i], ['pipeline', /pipelines?|पाइप/i]];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const has = (q: string, re: RegExp) => re.test(q);
const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

export function entities(q: string, now = new Date()) {
  const e: { category?: string; limit?: number; month?: string; query?: string } = {};
  const c = CATS.find(([, re]) => re.test(q)); if (c) e.category = c[0];
  const l = q.match(/(?:top|first|शीर्ष)\s*(\d{1,2})/i) ?? q.match(/(\d{1,2})\s*(?:roads|areas|issues|assets|complaints|items)/i); if (l) e.limit = Math.min(25, Math.max(1, Number(l[1])));
  const iso = q.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/); if (iso) e.month = `${iso[1]}-${iso[2]}`;
  else if (has(q, /last month|previous month|पिछले महीन|पिछला महीन/i)) e.month = ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  else { const mn = q.toLowerCase().match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s*(20\\d{2})?`)); if (mn && /report|रिपोर्ट/i.test(q)) { const y = Number(mn[2] ?? now.getUTCFullYear()); e.month = `${y}-${String(MONTHS.indexOf(mn[1]) + 1).padStart(2, '0')}`; } else if (has(q, /this month|monthly|इस महीन|मासिक/i)) e.month = ym(now); }
  const quoted = q.match(/["“'‘]([^"”'’]{2,60})["”'’]/); const idm = q.match(/\b([A-Z]{2,4}-[A-Z0-9-]{2,})\b/);
  e.query = quoted?.[1] ?? idm?.[1] ?? q.match(/(?:for|of|on|about|का|की|के लिए)\s+([A-Za-z0-9][\w\s.-]{2,50})$/i)?.[1]?.trim();
  return e;
}

/** Deterministic question → tool router (English, Hindi and Hinglish keywords). It never invents a tool: anything it cannot map returns null. */
export function plan(question: string, prev?: Prev, _lang: Lang = 'en', now = new Date()): Plan | null {
  const q = question.trim(); const e = entities(q, now); const lc = q.toLowerCase(); const R = (tool: string, args: Record<string, unknown>): Plan => ({ tool, args, via: 'rules' });
  const lim = e.limit ? { limit: e.limit } : {}; const catA = e.category ? { category: e.category } : {};
  if (has(lc, /report|रिपोर्ट/i) && has(lc, /month|monthly|महीन|मासिक|generate|बनाओ|बनाएं/i)) return R('monthly_report', e.month ? { month: e.month } : {});
  if (has(lc, /\bsla\b|service level|response time|resolution time|overdue|breach|समय सीमा|देरी/i)) return R('sla_status', {});
  if (has(lc, /emergenc|आपात/i)) return R('active_emergencies', {});
  if (has(lc, /budget|cost|spend|spent|बजट|खर्च|लागत/i)) return R('budget_estimate', {});
  if (has(lc, /complaint|शिकायत/i)) return R('unresolved_complaints', lim);
  if (has(lc, /(critical|severe|urgent|गंभीर).*(issue|incident|problem|infrastructure|समस्या|मामले|अवसंरचना)|(issue|incident|problem|समस्या|मामले).*(critical|गंभीर)/i)) return R('critical_issues', lim);
  if (has(lc, /immediate|urgent|right now|need(s)? (repair|maintenance|attention)|require(s)? .*(maintenance|repair)|तुरंत|अभी.*(मरम्मत|ध्यान)|मरम्मत/i) && !has(lc, /areas?|zones?|wards?/i)) return R('immediate_maintenance', { ...catA, ...lim });
  if (has(lc, /areas?|zones?|wards?|where|which (parts|localit)|इलाक|क्षेत्र|कहाँ|कहां/i) && has(lc, /damage|damaged|pothole|worst|highest|खराब|क्षति|गड्ढ/i)) return R('area_road_damage', { ...catA, ...lim });
  if (has(lc, /summar|inspection history|सारांश/i) && e.query && !has(lc, /all\b|सभी/i)) return R('asset_summary', { query: e.query });
  if (has(lc, /how many|number of|count|breakdown|distribution|by (category|status|severity|risk|priority)|कितने|कितनी|वर्गीकरण/i)) {
    const entity = has(lc, /work ?orders?|tasks?|कार्य/i) ? 'tasks' : has(lc, /incident|issue|complaint|मामल|समस्या/i) ? 'incidents' : 'assets';
    const by = has(lc, /risk|जोखिम/i) ? 'riskLevel' : has(lc, /severity|गंभीरता/i) ? 'severity' : has(lc, /priority|प्राथमिकता/i) ? 'priority' : has(lc, /status|स्थिति/i) ? 'status' : entity === 'assets' ? 'category' : entity === 'incidents' ? 'severity' : 'status';
    return R('count_by', { entity, by, ...catA });
  }
  if (has(lc, /\b(how|why|guideline|standard|procedure|method|best practice)\b|कैसे|क्यों|मानक|दिशानिर्देश/i)) return R('knowledge_answer', { question: q });
  if (prev && (e.category || e.limit || e.month)) return { tool: prev.tool, args: { ...prev.args, ...catA, ...lim, ...(e.month ? { month: e.month } : {}) }, via: 'followup' };
  return null;
}
