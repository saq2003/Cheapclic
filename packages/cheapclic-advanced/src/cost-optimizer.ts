/**
 * Cost Optimizer AI (Feature 7)
 * Picks the cheapest model that still meets a quality floor for a task.
 * Pure logic, no I/O — easy to test and to wire into any router.
 */
export interface ModelOption {
  id: string;
  /** USD per 1M input tokens */
  inputCostPer1M: number;
  /** USD per 1M output tokens */
  outputCostPer1M: number;
  /** 0..1 quality score for the task class (benchmark / eval based) */
  quality: number;
  /** max context tokens */
  contextTokens: number;
  /** optional capabilities e.g. ["vision","tools","json"] */
  capabilities?: string[];
}
export interface TaskProfile {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  /** minimum acceptable quality 0..1 — quality must not drop below this */
  minQuality: number;
  requiredCapabilities?: string[];
  /** hard budget in USD for this task, optional */
  maxCostUsd?: number;
}
export interface ModelChoice {
  model: ModelOption;
  estimatedCostUsd: number;
  /** how much cheaper than the most expensive eligible model, 0..1 */
  savingsVsMostExpensive: number;
  reason: string;
}
function assertFiniteNonNegative(name:string,v:number){if(!Number.isFinite(v)||v<0)throw new Error(`${name} must be finite and >= 0`)}
export function estimateCostUsd(m: ModelOption, t: TaskProfile): number {
  assertFiniteNonNegative("estimatedInputTokens",t.estimatedInputTokens);
  assertFiniteNonNegative("estimatedOutputTokens",t.estimatedOutputTokens);
  assertFiniteNonNegative("inputCostPer1M",m.inputCostPer1M);
  assertFiniteNonNegative("outputCostPer1M",m.outputCostPer1M);
  return (t.estimatedInputTokens / 1e6) * m.inputCostPer1M +
         (t.estimatedOutputTokens / 1e6) * m.outputCostPer1M;
}
export function eligibleModels(models: ModelOption[], t: TaskProfile): ModelOption[] {
  assertFiniteNonNegative("estimatedInputTokens",t.estimatedInputTokens);
  assertFiniteNonNegative("estimatedOutputTokens",t.estimatedOutputTokens);
  if(!Number.isFinite(t.minQuality)||t.minQuality<0||t.minQuality>1)throw new Error("minQuality must be 0..1");
  if(t.maxCostUsd!==undefined)assertFiniteNonNegative("maxCostUsd",t.maxCostUsd);
  const need = t.estimatedInputTokens + t.estimatedOutputTokens;
  return models.filter(m =>
    Number.isFinite(m.quality) && m.quality >= t.minQuality && m.quality <= 1 && Number.isFinite(m.contextTokens) &&
    m.contextTokens >= need &&
    (t.requiredCapabilities ?? []).every(c => (m.capabilities ?? []).includes(c)) &&
    (t.maxCostUsd === undefined || estimateCostUsd(m, t) <= t.maxCostUsd));
}
/**
 * Cheapest eligible model. Ties broken by higher quality.
 * Returns null when nothing meets the quality floor — caller must
 * relax the floor explicitly; we never silently drop quality.
 */
export function chooseModel(models: ModelOption[], t: TaskProfile): ModelChoice | null {
  const pool = eligibleModels(models, t);
  if (pool.length === 0) return null;
  const sorted = [...pool].sort((a, b) =>
    estimateCostUsd(a, t) - estimateCostUsd(b, t) || b.quality - a.quality);
  const best = sorted[0];
  const worstCost = estimateCostUsd(sorted[sorted.length - 1], t);
  const cost = estimateCostUsd(best, t);
  return {
    model: best,
    estimatedCostUsd: cost,
    savingsVsMostExpensive: worstCost > 0 ? 1 - cost / worstCost : 0,
    reason: `Cheapest model meeting quality>=${t.minQuality} (${best.quality}) at $${cost.toFixed(6)}`,
  };
}
/** Escalation ladder: if a cheap model fails validation, next step up. */
export function escalationLadder(models: ModelOption[], t: TaskProfile): ModelOption[] {
  return eligibleModels(models, t)
    .sort((a, b) => estimateCostUsd(a, t) - estimateCostUsd(b, t));
}
