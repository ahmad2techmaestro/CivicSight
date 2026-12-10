// Transparent, deterministic rules. The health score is an inspector-recorded observation (0-100), NOT a model prediction.
export type Condition = 'good' | 'fair' | 'poor' | 'critical';
export type Risk = 'low' | 'moderate' | 'high' | 'critical';

export const conditionFromScore = (s: number): Condition => (s >= 75 ? 'good' : s >= 50 ? 'fair' : s >= 25 ? 'poor' : 'critical');
export const riskFromScore = (s: number): Risk => (s >= 75 ? 'low' : s >= 50 ? 'moderate' : s >= 25 ? 'high' : 'critical');
const ORDER: Risk[] = ['low', 'moderate', 'high', 'critical'];
/** Risk is the worse of the score-derived level and one level above `low` if a critical incident is open. */
export function effectiveRisk(score: number | undefined, hasOpenCriticalIncident: boolean): Risk {
  const base = score == null ? 'low' : riskFromScore(score);
  if (!hasOpenCriticalIncident) return base;
  return ORDER[Math.max(ORDER.indexOf(base), ORDER.indexOf('high'))];
}
