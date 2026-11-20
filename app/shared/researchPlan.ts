/** Current block plus two upcoming uncached guides. One replaceable plan per connected phone. */
export const MAX_RESEARCH_PLAN = 3;
export function researchPlan(current: string, candidates: string[], ready: (id: string) => boolean): string[] {
  return [current, ...[...new Set(candidates)].filter(id => id !== current && !ready(id)).slice(0, MAX_RESEARCH_PLAN - 1)];
}
