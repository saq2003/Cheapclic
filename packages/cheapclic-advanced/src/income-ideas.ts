/**
 * Auto Income Ideas (Feature 9)
 * Scores researched opportunities and turns the winner into a plan.
 * Research itself (web search) is injected — this module never
 * fabricates market data; it ranks evidence the caller supplies.
 */
import { newBusiness, type Business } from "./auto-business.ts";

export interface IncomeIdea {
  id: string;
  title: string;
  /** 0..1 each, from research evidence */
  demand: number; // proven demand / search volume
  competition: number; // 0 = none, 1 = saturated
  marginPotential: number; // gross margin potential
  speedToRevenue: number; // how fast first money can arrive
  startupCostUsd: number;
  /** evidence links/notes backing the scores */
  evidence: readonly string[];
}

export type IdeaVerdict =
  | "no evidence — research first"
  | "strong — build a plan"
  | "viable — validate demand cheaply first"
  | "weak — skip or re-research";

export interface ScoreWeights {
  readonly demand: number;
  readonly margin: number;
  readonly speed: number;
  readonly lowCompetition: number;
}

export interface ScoredIdea extends Omit<IncomeIdea, "evidence"> {
  evidence: string[];
  score: number;
  verdict: IdeaVerdict;
}

export interface ResearchAdapter {
  research(topic: string): Promise<IncomeIdea[]>;
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  demand: 0.35,
  margin: 0.3,
  speed: 0.2,
  lowCompetition: 0.15,
};

function sanitizeText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function scoreIdea(idea: IncomeIdea, weights: ScoreWeights = DEFAULT_WEIGHTS): ScoredIdea {
  if (!idea || typeof idea !== "object") throw new Error("idea must be a non-null object");
  if (!weights || typeof weights !== "object") throw new Error("weights must be a non-null object");
  if (typeof idea.id !== "string" || idea.id.trim().length === 0) {
    throw new Error("idea id must be a non-empty string");
  }
  if (typeof idea.title !== "string" || idea.title.trim().length === 0) {
    throw new Error("idea title must be a non-empty string");
  }
  for (const k of ["demand", "competition", "marginPotential", "speedToRevenue"] as const) {
    if (!Number.isFinite(idea[k]) || idea[k] < 0 || idea[k] > 1) {
      throw new Error(`${k} must be 0..1`);
    }
  }
  if (!Number.isFinite(idea.startupCostUsd) || idea.startupCostUsd < 0) {
    throw new Error("startupCostUsd must be finite and >= 0");
  }
  if (!Array.isArray(idea.evidence)) throw new Error("evidence must be an array");
  const cleanEvidence: string[] = [];
  for (const item of idea.evidence) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error("evidence entries must be non-empty strings");
    }
    cleanEvidence.push(item.trim());
  }

  const weightValues = [weights.demand, weights.margin, weights.speed, weights.lowCompetition];
  const wsum = weightValues.reduce((sum, w) => sum + w, 0);
  if (!weightValues.every((w) => Number.isFinite(w) && w >= 0) || !Number.isFinite(wsum) || wsum <= 0) {
    throw new Error("weights must be finite, >=0, and not all zero");
  }

  const rawScore =
    (idea.demand * weights.demand +
      idea.marginPotential * weights.margin +
      idea.speedToRevenue * weights.speed +
      (1 - idea.competition) * weights.lowCompetition) /
    wsum;
  const score = Math.round(rawScore * 1000) / 1000;
  const verdict: IdeaVerdict =
    cleanEvidence.length === 0
      ? "no evidence — research first"
      : score >= 0.7
        ? "strong — build a plan"
        : score >= 0.5
          ? "viable — validate demand cheaply first"
          : "weak — skip or re-research";

  return {
    ...idea,
    id: idea.id.trim(),
    title: sanitizeText(idea.title),
    evidence: cleanEvidence,
    score,
    verdict,
  };
}

export function rankIdeas(
  ideas: readonly IncomeIdea[],
  weights: ScoreWeights = DEFAULT_WEIGHTS,
): ScoredIdea[] {
  if (!Array.isArray(ideas)) throw new Error("ideas must be an array");
  return ideas
    .map((idea) => scoreIdea(idea, weights))
    .sort((a, b) => {
      const aHasEvidence = a.evidence.length > 0 ? 1 : 0;
      const bHasEvidence = b.evidence.length > 0 ? 1 : 0;
      if (aHasEvidence !== bHasEvidence) return bHasEvidence - aHasEvidence;
      if (b.score !== a.score) return b.score - a.score;
      return a.startupCostUsd - b.startupCostUsd;
    });
}

export interface IncomePlan {
  ideaId: string;
  title: string;
  startupCostUsd: number;
  verdict: IdeaVerdict;
  steps: string[];
}

export function makePlan(idea: ScoredIdea): IncomePlan {
  if (!idea || typeof idea !== "object") throw new Error("scored idea required");
  if (typeof idea.id !== "string" || !idea.id.trim()) throw new Error("idea id required");
  if (typeof idea.title !== "string" || !idea.title.trim()) throw new Error("idea title required");
  if (!Number.isFinite(idea.startupCostUsd) || idea.startupCostUsd < 0) {
    throw new Error("startupCostUsd must be finite and >= 0");
  }
  const title = sanitizeText(idea.title);
  const evidenceCount = Array.isArray(idea.evidence) ? idea.evidence.length : 0;

  let steps: string[];
  if (idea.verdict === "no evidence — research first" || evidenceCount === 0) {
    steps = [
      `Gather primary market evidence for "${title}" (pricing, search volume, competitor reviews)`,
      "Do not spend startup capital until at least 2 independent evidence sources confirm demand",
      "Re-score the opportunity with verified evidence links",
    ];
  } else if (idea.verdict === "weak — skip or re-research") {
    steps = [
      `Pause spending on "${title}" — current score (${idea.score}) is below viability threshold`,
      "Identify which factor dragged the score down (demand, margin, speed, or competition)",
      "Re-research a narrower niche or pivot to the next ranked idea",
    ];
  } else {
    steps = [
      `Validate: confirm demand with evidence (${evidenceCount} sources) before spending`,
      `Build minimum offer for "${title}" within $${idea.startupCostUsd} startup budget`,
      "Launch to first 10 customers, measure conversion and margin",
      "If margin holds, hand to Auto Business workflow for store + orders",
      "Weekly report: revenue, cost, profit; kill or scale by numbers",
    ];
  }

  return {
    ideaId: idea.id.trim(),
    title,
    startupCostUsd: idea.startupCostUsd,
    verdict: idea.verdict,
    steps,
  };
}

/** Hands a validated income idea directly into the Auto Business state machine. */
export function handoffToAutoBusiness(idea: ScoredIdea, businessId?: string): Business {
  if (idea.verdict !== "strong — build a plan" && idea.verdict !== "viable — validate demand cheaply first") {
    throw new Error(`cannot launch Auto Business from verdict: ${idea.verdict}`);
  }
  const id = (businessId ?? idea.id).trim();
  if (!id) throw new Error("business id required");
  return newBusiness(id, sanitizeText(idea.title));
}
