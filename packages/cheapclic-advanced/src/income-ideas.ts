/**
 * Auto Income Ideas (Feature 9)
 * Scores researched opportunities and turns the winner into a plan.
 * Research itself (web search) is injected — this module never
 * fabricates market data; it ranks evidence the caller supplies.
 */
export interface IncomeIdea {
  id: string;
  title: string;
  /** 0..1 each, from research evidence */
  demand: number;          // proven demand / search volume
  competition: number;     // 0 = none, 1 = saturated
  marginPotential: number; // gross margin potential
  speedToRevenue: number;  // how fast first money can arrive
  startupCostUsd: number;
  /** evidence links/notes backing the scores */
  evidence: string[];
}
export interface ScoredIdea extends IncomeIdea { score: number; verdict: string }
export const DEFAULT_WEIGHTS = { demand: 0.35, margin: 0.3, speed: 0.2, lowCompetition: 0.15 } as const;
export function scoreIdea(idea: IncomeIdea, weights = DEFAULT_WEIGHTS): ScoredIdea {
  for (const k of ["demand", "competition", "marginPotential", "speedToRevenue"] as const) {
    if (!Number.isFinite(idea[k]) || idea[k] < 0 || idea[k] > 1) throw new Error(`${k} must be 0..1`);
  }
  if(!Number.isFinite(idea.startupCostUsd)||idea.startupCostUsd<0)throw new Error("startupCostUsd must be finite and >= 0");
  if(!Array.isArray(idea.evidence))throw new Error("evidence must be an array");
  const wsum=weights.demand+weights.margin+weights.speed+weights.lowCompetition;
  if(![weights.demand,weights.margin,weights.speed,weights.lowCompetition].every(w=>Number.isFinite(w)&&w>=0)||wsum<=0)throw new Error("weights must be finite, >=0, and not all zero");
  const score = idea.demand * weights.demand + idea.marginPotential * weights.margin +
    idea.speedToRevenue * weights.speed + (1 - idea.competition) * weights.lowCompetition;
  const verdict = idea.evidence.length === 0 ? "no evidence — research first"
    : score >= 0.7 ? "strong — build a plan"
    : score >= 0.5 ? "viable — validate demand cheaply first"
    : "weak — skip or re-research";
  return { ...idea, score: Math.round(score * 1000) / 1000, verdict };
}
export function rankIdeas(ideas: IncomeIdea[]): ScoredIdea[] {
  return ideas.map(i => scoreIdea(i)).sort((a, b) => b.score - a.score);
}
export interface IncomePlan { ideaId: string; title: string; startupCostUsd: number; steps: string[] }
export function makePlan(idea: ScoredIdea): IncomePlan {
  return {
    ideaId: idea.id, title: idea.title, startupCostUsd: idea.startupCostUsd,
    steps: [
      `Validate: confirm demand with evidence (${idea.evidence.length} sources) before spending`,
      `Build minimum offer for "${idea.title}" within $${idea.startupCostUsd} startup budget`,
      "Launch to first 10 customers, measure conversion and margin",
      "If margin holds, hand to Auto Business workflow for store + orders",
      "Weekly report: revenue, cost, profit; kill or scale by numbers",
    ],
  };
}
