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
  /** Optional USD per 1M cached input tokens */
  cachedInputCostPer1M?: number;
  /** 0..1 quality score for the task class (benchmark / eval based) */
  quality: number;
  /** max context tokens */
  contextTokens: number;
  /** optional max output tokens limit */
  maxOutputTokens?: number;
  /** optional capabilities e.g. ["vision","tools","json"] */
  capabilities?: readonly string[];
}

export interface TaskProfile {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  /** minimum acceptable quality 0..1 — quality must not drop below this */
  minQuality: number;
  requiredCapabilities?: readonly string[];
  /** hard budget in USD for this task, optional */
  maxCostUsd?: number;
}

export interface TokenUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

export interface ModelChoice {
  model: ModelOption;
  estimatedCostUsd: number;
  /** how much cheaper than the most expensive eligible model, 0..1 */
  savingsVsMostExpensive: number;
  reason: string;
}

const MICRO_DOLLAR_SCALE = 1e6;

function assertFiniteNonNegative(name: string, v: number): void {
  if (!Number.isFinite(v) || v < 0) {
    throw new Error(`${name} must be finite and >= 0`);
  }
}

function toMicroDollars(usd: number): number {
  return Math.round(usd * MICRO_DOLLAR_SCALE);
}

function isValidModel(m: ModelOption): boolean {
  if (!m || typeof m !== "object") return false;
  if (typeof m.id !== "string" || m.id.trim().length === 0) return false;
  if (!Number.isFinite(m.inputCostPer1M) || m.inputCostPer1M < 0) return false;
  if (!Number.isFinite(m.outputCostPer1M) || m.outputCostPer1M < 0) return false;
  if (
    m.cachedInputCostPer1M !== undefined &&
    (!Number.isFinite(m.cachedInputCostPer1M) || m.cachedInputCostPer1M < 0)
  ) {
    return false;
  }
  if (!Number.isFinite(m.quality) || m.quality < 0 || m.quality > 1) return false;
  if (!Number.isFinite(m.contextTokens) || m.contextTokens < 0) return false;
  if (
    m.maxOutputTokens !== undefined &&
    (!Number.isFinite(m.maxOutputTokens) || m.maxOutputTokens < 0)
  ) {
    return false;
  }
  return true;
}

function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.000001) return `$${usd.toExponential(2)}`;
  return `$${usd.toFixed(6)}`;
}

export function estimateCostUsd(m: ModelOption, t: TaskProfile): number {
  assertFiniteNonNegative("estimatedInputTokens", t.estimatedInputTokens);
  assertFiniteNonNegative("estimatedOutputTokens", t.estimatedOutputTokens);
  assertFiniteNonNegative("inputCostPer1M", m.inputCostPer1M);
  assertFiniteNonNegative("outputCostPer1M", m.outputCostPer1M);
  const raw =
    (t.estimatedInputTokens / 1e6) * m.inputCostPer1M +
    (t.estimatedOutputTokens / 1e6) * m.outputCostPer1M;
  assertFiniteNonNegative("estimatedCostUsd", raw);
  return Math.round(raw * 1e12) / 1e12;
}

export function computeActualCostUsd(m: ModelOption, usage: TokenUsage): number {
  assertFiniteNonNegative("inputCostPer1M", m.inputCostPer1M);
  assertFiniteNonNegative("outputCostPer1M", m.outputCostPer1M);
  const input = usage.inputTokens ?? 0;
  const cached = usage.cachedInputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  assertFiniteNonNegative("inputTokens", input);
  assertFiniteNonNegative("cachedInputTokens", cached);
  assertFiniteNonNegative("outputTokens", output);
  const cachedRate = m.cachedInputCostPer1M ?? m.inputCostPer1M;
  assertFiniteNonNegative("cachedInputCostPer1M", cachedRate);
  const raw =
    (input / 1e6) * m.inputCostPer1M +
    (cached / 1e6) * cachedRate +
    (output / 1e6) * m.outputCostPer1M;
  assertFiniteNonNegative("actualCostUsd", raw);
  return Math.round(raw * 1e12) / 1e12;
}

export function eligibleModels(models: readonly ModelOption[], t: TaskProfile): ModelOption[] {
  if (!Array.isArray(models)) throw new Error("models must be an array");
  assertFiniteNonNegative("estimatedInputTokens", t.estimatedInputTokens);
  assertFiniteNonNegative("estimatedOutputTokens", t.estimatedOutputTokens);
  if (!Number.isFinite(t.minQuality) || t.minQuality < 0 || t.minQuality > 1) {
    throw new Error("minQuality must be 0..1");
  }
  if (t.maxCostUsd !== undefined) {
    assertFiniteNonNegative("maxCostUsd", t.maxCostUsd);
  }
  const need = t.estimatedInputTokens + t.estimatedOutputTokens;
  if (!Number.isFinite(need)) throw new Error("total tokens overflow");
  const maxCostMicro = t.maxCostUsd !== undefined ? toMicroDollars(t.maxCostUsd) : undefined;
  const required = t.requiredCapabilities ?? [];

  return models.filter((m) => {
    if (!isValidModel(m)) return false;
    if (m.quality < t.minQuality) return false;
    if (m.contextTokens < need) return false;
    if (m.maxOutputTokens !== undefined && m.maxOutputTokens < t.estimatedOutputTokens) {
      return false;
    }
    if (!required.every((c) => (m.capabilities ?? []).includes(c))) return false;
    let cost: number;
    try {
      cost = estimateCostUsd(m, t);
    } catch {
      return false;
    }
    if (maxCostMicro !== undefined && toMicroDollars(cost) > maxCostMicro) return false;
    return true;
  });
}

function scoredPool(
  models: readonly ModelOption[],
  t: TaskProfile,
): Array<{ model: ModelOption; cost: number; costMicro: number }> {
  return eligibleModels(models, t)
    .map((model) => {
      const cost = estimateCostUsd(model, t);
      return { model, cost, costMicro: toMicroDollars(cost) };
    })
    .sort((a, b) => a.costMicro - b.costMicro || a.cost - b.cost || b.model.quality - a.model.quality);
}

/**
 * Cheapest eligible model. Ties broken by higher quality.
 * Returns null when nothing meets the quality floor — caller must
 * relax the floor explicitly; we never silently drop quality.
 */
export function chooseModel(models: readonly ModelOption[], t: TaskProfile): ModelChoice | null {
  const sorted = scoredPool(models, t);
  if (sorted.length === 0) return null;
  const best = sorted[0]!;
  const worst = sorted[sorted.length - 1]!;
  return {
    model: best.model,
    estimatedCostUsd: best.cost,
    savingsVsMostExpensive: worst.cost > 0 ? Math.max(0, 1 - best.cost / worst.cost) : 0,
    reason: `Cheapest model meeting quality>=${t.minQuality} (${best.model.quality}) at ${formatUsd(best.cost)}`,
  };
}

/**
 * Escalation ladder: Pareto frontier ordered by ascending cost where each
 * subsequent step offers strictly higher quality than the previous step.
 */
export function escalationLadder(models: readonly ModelOption[], t: TaskProfile): ModelOption[] {
  const sorted = scoredPool(models, t);
  const ladder: ModelOption[] = [];
  let maxQuality = -1;
  for (const entry of sorted) {
    if (entry.model.quality > maxQuality) {
      ladder.push(entry.model);
      maxQuality = entry.model.quality;
    }
  }
  return ladder;
}

/** Return the next strictly higher-quality model on the escalation ladder. */
export function nextEscalationStep(
  models: readonly ModelOption[],
  t: TaskProfile,
  failedModelId: string,
): ModelOption | null {
  const ladder = escalationLadder(models, t);
  const idx = ladder.findIndex((m) => m.id === failedModelId);
  if (idx === -1) return ladder[0] ?? null;
  return ladder[idx + 1] ?? null;
}
