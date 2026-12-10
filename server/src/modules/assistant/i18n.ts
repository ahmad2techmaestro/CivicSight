export type Lang = 'en' | 'hi';
/** Hindi text below was written by the developer, not a certified translator: have a native speaker review it before public use. */
const S = {
  en: {
    area_title: 'Areas with the most road damage', area_basis: 'Ranked by severity-weighted damage reports in the last 90 days (low 1, medium 2, high 3, critical 4). Area = the zone (geofence) containing the report; with no zone, a 1 km grid cell.',
    crit_title: 'Open critical and high-severity issues', imm_title: 'Roads that need attention now', imm_basis: 'Rule-based screen of recorded data (not a prediction): an open high/critical incident, a latest health score under 40, or a critical risk level. Roads that already have an open work order are marked.',
    cmp_title: 'Unresolved complaints', bud_title: 'Maintenance budget picture', rep_title: 'Monthly infrastructure report', asset_title: 'Inspection summary', count_title: 'Breakdown', kb_title: 'From the knowledge base',
    none: 'Nothing matches in the records.', unmatched: 'I could not map that to a question I can answer from the records. Try one of the examples, or rephrase with what you want counted, listed or summarised.',
    denied: 'Your role cannot read this data.', sla_title: 'SLA performance', emg_title: 'Active emergencies',
    cols: { area: 'Area', roads: 'Roads', reports: 'Reports (90 d)', weighted: 'Weighted', open: 'Open', avgHealth: 'Avg health', ticket: 'Ticket', title: 'Title', severity: 'Severity', status: 'Status', asset: 'Asset', age: 'Age (days)', dept: 'Department', score: 'Score', why: 'Why', channel: 'Channel', count: 'Count', value: 'Value' },
  },
  hi: {
    area_title: 'सड़क क्षति वाले सबसे प्रभावित क्षेत्र', area_basis: 'पिछले 90 दिनों की क्षति-रिपोर्टों के गंभीरता-भारित योग से क्रम (कम 1, मध्यम 2, उच्च 3, गंभीर 4)। क्षेत्र = रिपोर्ट जिस ज़ोन (जियोफेंस) में आती है; ज़ोन न हो तो 1 किमी का ग्रिड।',
    crit_title: 'खुले गंभीर और उच्च-गंभीरता वाले मामले', imm_title: 'जिन सड़कों पर अभी ध्यान चाहिए', imm_basis: 'दर्ज आँकड़ों पर नियम-आधारित जाँच (भविष्यवाणी नहीं): खुला उच्च/गंभीर मामला, ताज़ा स्वास्थ्य स्कोर 40 से कम, या गंभीर जोखिम स्तर। जिन सड़कों पर कार्य-आदेश पहले से खुला है उन पर निशान है।',
    cmp_title: 'अनसुलझी शिकायतें', bud_title: 'रखरखाव बजट की स्थिति', rep_title: 'मासिक अवसंरचना रिपोर्ट', asset_title: 'निरीक्षण सारांश', count_title: 'वर्गीकरण', kb_title: 'ज्ञान-भंडार से',
    none: 'रिकॉर्ड में कुछ नहीं मिला।', unmatched: 'मैं इसे ऐसे प्रश्न से नहीं जोड़ पाया जिसका उत्तर रिकॉर्ड से दिया जा सके। उदाहरणों में से कोई चुनें, या बताएँ कि क्या गिनना, सूची बनाना या सारांश करना है।',
    denied: 'आपकी भूमिका यह डेटा नहीं देख सकती।', sla_title: 'SLA प्रदर्शन', emg_title: 'सक्रिय आपात स्थितियाँ',
    cols: { area: 'क्षेत्र', roads: 'सड़कें', reports: 'रिपोर्ट (90 दिन)', weighted: 'भारित', open: 'खुले', avgHealth: 'औसत स्वास्थ्य', ticket: 'टिकट', title: 'शीर्षक', severity: 'गंभीरता', status: 'स्थिति', asset: 'संपत्ति', age: 'आयु (दिन)', dept: 'विभाग', score: 'स्कोर', why: 'कारण', channel: 'माध्यम', count: 'संख्या', value: 'मान' },
  },
} as const;
export const tr = (lang: Lang) => S[lang];
export const detectLang = (q: string): Lang => (/[ऀ-ॿ]/.test(q) ? 'hi' : 'en');
export const SUGGEST: Record<Lang, string[]> = {
  en: ['Which areas have the highest road damage?', 'Show all critical infrastructure issues.', 'Which roads require immediate maintenance?', 'Summarize all unresolved complaints.', 'What is the estimated maintenance budget?', 'Generate monthly infrastructure report.'],
  hi: ['किन क्षेत्रों में सड़क क्षति सबसे ज़्यादा है?', 'सभी गंभीर अवसंरचना समस्याएँ दिखाओ।', 'किन सड़कों की तुरंत मरम्मत चाहिए?', 'सभी अनसुलझी शिकायतों का सारांश दो।', 'अनुमानित रखरखाव बजट कितना है?', 'मासिक अवसंरचना रिपोर्ट बनाओ।'],
};
