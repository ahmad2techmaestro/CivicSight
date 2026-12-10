import type { Finding, Proposal, Reference } from './types.js';
const LABEL: Record<string, string> = { verified_fact: 'Verified facts', historical_observation: 'Historical observations', model_prediction: 'Model predictions', probable_explanation: 'Probable explanations', unverified_hypothesis: 'Unverified hypotheses' };
const BLURB: Record<string, string> = { verified_fact: 'Confirmed by a person or a verified record.', historical_observation: 'What the stored records show. Not independently verified.', model_prediction: 'Output of a statistical model or detector. A prediction, not a fact.', probable_explanation: 'Supported by specific findings but not proven; association is not cause.', unverified_hypothesis: 'A possibility with little or no supporting data. Untested.' };

export function buildReport(a: { runId: string; asset: any; question: string; findings: Finding[]; gaps: { agent: string; reason: string }[]; references: Reference[]; proposals: Proposal[]; steps: any[]; verification?: { verdict: string; checks: { label: string; status: string; detail: string }[] } }) {
  const L: string[] = [];
  L.push(`# Investigation: ${a.asset.name} (${a.asset.assetId})`, '', `**Question:** ${a.question}`, `**Run:** ${a.runId}`, '', '> AI-assisted analysis. Findings are labelled by how well they are supported. Nothing here is an official repair order; all proposed actions need a person\'s approval.', '');
  L.push('## Scope', '', `Agents run: ${a.steps.filter((s) => s.status === 'ok').map((s) => s.agent).join(', ') || 'none'}.`, a.steps.some((s) => s.status === 'skipped' || s.status === 'failed') ? `Skipped or failed: ${a.steps.filter((s) => s.status !== 'ok').map((s) => `${s.agent} (${s.status})`).join(', ')}.` : '', '');
  for (const cls of Object.keys(LABEL)) {
    const fs = a.findings.filter((f) => f.cls === cls);
    L.push(`## ${LABEL[cls]}`, '', `_${BLURB[cls]}_`, '');
    if (!fs.length) L.push('None.', ''); else { for (const f of fs) L.push(`- **[${f.id}]** ${f.text}`); L.push(''); }
  }
  if (a.verification) { L.push('## Supervisor verification', '', `Verdict: **${a.verification.verdict.replace(/_/g, ' ')}**`, ''); for (const c of a.verification.checks) L.push(`- ${c.status.toUpperCase()}: ${c.label}. ${c.detail}`); L.push(''); }
  L.push('## Missing data and limits', '');
  if (!a.gaps.length) L.push('No gaps were reported.'); else for (const g of a.gaps) L.push(`- (${g.agent}) ${g.reason}`);
  L.push('', '## Reference passages (from the knowledge base)', '', '_Generic guidance text. These are not facts about this asset._', '');
  if (!a.references.length) L.push('None cited.'); else for (const r of a.references) L.push(`- **[${r.id}]** ${r.citation} — "${r.text.replace(/\s+/g, ' ').slice(0, 280)}…" (licence: ${r.licence})`);
  L.push('', '## Recommended actions (pending human approval)', '');
  if (!a.proposals.length) L.push('None proposed.'); else for (const p of a.proposals) L.push(`- **[${p.id}]** ${p.title} — ${p.rationale} _(status: ${p.status}; supported by ${p.supportFindings.join(', ') || 'no finding'})_`);
  L.push('', '---', '_Method: deterministic specialist agents read stored records, run only configured services, and label every finding. No figure is invented; absent data is listed above._');
  return L.filter((x, i) => x !== '' || L[i - 1] !== '').join('\n');
}
