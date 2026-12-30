/**
 * Multi-model debate (Feature 2): collect answers across distinct models,
 * optionally run critique/revision rounds, cluster normalized answers,
 * enforce quorum/timeouts/spend caps, and return structured consensus metadata.
 */
import type { SecurityGuard } from "./security-guard.ts";

export interface Candidate {
  modelId: string;
  answer: string;
  confidence: number;
}

export interface VoteBucket {
  normalizedAnswer: string;
  totalConfidence: number;
  votes: number;
  best: Candidate;
}

export interface JudgeOptions {
  normalizeAnswer?: (answer: string) => string;
  minQuorum?: number;
  minConfidence?: number;
}

export interface DebateOptions extends JudgeOptions {
  maxModels?: number;
  maxRounds?: number;
  timeoutMs?: number;
  estimatedCostPerCallUsd?: number;
  maxCostUsd?: number;
  guard?: SecurityGuard;
  agentId?: string;
}

export interface DebateError {
  modelId: string;
  round: number;
  error: string;
}

export interface DebateResult {
  winner: Candidate | null;
  consensusScore: number;
  totalConfidence: number;
  quorumMet: boolean;
  tied: boolean;
  roundsCompleted: number;
  votes: VoteBucket[];
  errors: DebateError[];
}

export type ModelCaller = (
  modelId: string,
  prompt: string,
  signal?: AbortSignal,
) => Promise<Candidate>;

export function defaultNormalizeAnswer(answer: string): string {
  return answer
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ");
}

function validateCandidate(c: unknown): c is Candidate {
  if (!c || typeof c !== "object") return false;
  const cand = c as Partial<Candidate>;
  if (typeof cand.modelId !== "string" || cand.modelId.trim().length === 0) return false;
  if (typeof cand.answer !== "string" || cand.answer.trim().length === 0) return false;
  if (!Number.isFinite(cand.confidence) || cand.confidence < 0 || cand.confidence > 1) return false;
  return true;
}

export function judgeDetailed(candidates: readonly Candidate[], opts: JudgeOptions = {}): DebateResult {
  if (!Array.isArray(candidates)) throw new Error("candidates must be an array");
  const normalize = opts.normalizeAnswer ?? defaultNormalizeAnswer;
  const byAnswer = new Map<string, VoteBucket>();
  const seenModels = new Set<string>();
  let totalConfidence = 0;

  for (const c of candidates) {
    if (!c || typeof c !== "object") throw new Error("candidate must be an object");
    if (typeof c.confidence !== "number" || !Number.isFinite(c.confidence) || c.confidence < 0 || c.confidence > 1) {
      throw new Error("confidence must be 0..1");
    }
    if (typeof c.modelId !== "string" || !c.modelId.trim()) {
      throw new Error("candidate modelId required");
    }
    if (typeof c.answer !== "string" || !c.answer.trim()) {
      continue;
    }
    const modelKey = c.modelId.trim();
    if (seenModels.has(modelKey)) {
      throw new Error(`duplicate vote from model ${modelKey}`);
    }
    seenModels.add(modelKey);

    const key = normalize(c.answer);
    if (!key) continue;
    totalConfidence += c.confidence;
    const cur = byAnswer.get(key);
    if (!cur) {
      byAnswer.set(key, {
        normalizedAnswer: key,
        totalConfidence: c.confidence,
        votes: 1,
        best: { modelId: modelKey, answer: c.answer, confidence: c.confidence },
      });
    } else {
      cur.totalConfidence += c.confidence;
      cur.votes += 1;
      if (c.confidence > cur.best.confidence) {
        cur.best = { modelId: modelKey, answer: c.answer, confidence: c.confidence };
      }
    }
  }

  const votes = [...byAnswer.values()].sort(
    (a, b) => b.totalConfidence - a.totalConfidence || b.votes - a.votes,
  );
  const top = votes[0];
  const second = votes[1];
  const minQuorum = opts.minQuorum ?? 1;
  const minConfidence = opts.minConfidence ?? 0;

  if (!top) {
    return {
      winner: null,
      consensusScore: 0,
      totalConfidence: 0,
      quorumMet: false,
      tied: false,
      roundsCompleted: 1,
      votes,
      errors: [],
    };
  }

  const tied =
    second !== undefined && Math.abs(top.totalConfidence - second.totalConfidence) < 1e-12;
  const consensusScore = totalConfidence > 0 ? top.totalConfidence / totalConfidence : 0;
  const quorumMet = seenModels.size >= minQuorum && top.totalConfidence >= minConfidence;

  return {
    winner: quorumMet ? top.best : null,
    consensusScore,
    totalConfidence,
    quorumMet,
    tied,
    roundsCompleted: 1,
    votes,
    errors: [],
  };
}

export function judge(candidates: readonly Candidate[], opts?: JudgeOptions): Candidate | null {
  return judgeDetailed(candidates, opts).winner;
}

function callWithTimeout(
  call: ModelCaller,
  modelId: string,
  prompt: string,
  timeoutMs: number,
): Promise<Candidate> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`model ${modelId} timed out after ${timeoutMs}ms`));
      reject(new Error(`model ${modelId} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  return Promise.race([
    Promise.resolve().then(() => call(modelId, prompt, controller.signal)),
    timeoutPromise,
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function sanitizePeerSnippet(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 400);
}

export async function debateDetailed(
  models: readonly string[],
  prompt: string,
  call: ModelCaller,
  opts: DebateOptions = {},
): Promise<DebateResult> {
  if (!Array.isArray(models)) throw new Error("models must be an array");
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("prompt required");
  const maxModels = opts.maxModels ?? 10;
  const maxRounds = opts.maxRounds ?? 1;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  if (!Number.isInteger(maxModels) || maxModels < 1) throw new Error("maxModels must be >= 1");
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error("maxRounds must be >= 1");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs must be > 0");

  // Deduplicate models to prevent vote stuffing and duplicate billing.
  const uniqueModels = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  if (uniqueModels.length === 0) {
    return judgeDetailed([], opts);
  }
  if (uniqueModels.length > maxModels) {
    throw new Error(`too many models (${uniqueModels.length} > maxModels ${maxModels})`);
  }

  const perCallUsd = opts.estimatedCostPerCallUsd ?? 0;
  if (!Number.isFinite(perCallUsd) || perCallUsd < 0) {
    throw new Error("estimatedCostPerCallUsd must be finite and >= 0");
  }
  const estimatedTotalUsd = uniqueModels.length * maxRounds * perCallUsd;
  if (opts.maxCostUsd !== undefined) {
    if (!Number.isFinite(opts.maxCostUsd) || opts.maxCostUsd < 0) {
      throw new Error("maxCostUsd must be finite and >= 0");
    }
    if (estimatedTotalUsd > opts.maxCostUsd) {
      throw new Error(`estimated debate cost $${estimatedTotalUsd.toFixed(4)} exceeds maxCostUsd $${opts.maxCostUsd}`);
    }
  }
  if (opts.guard && estimatedTotalUsd > 0) {
    const decision = opts.guard.check({
      agentId: opts.agentId ?? "multi-model-debate",
      kind: "spend",
      description: `debate across ${uniqueModels.length} models x ${maxRounds} rounds`,
      amountUsd: estimatedTotalUsd,
    });
    if (!decision.allowed) {
      throw new Error(`security guard blocked debate: ${decision.reason}`);
    }
  }

  const errors: DebateError[] = [];
  let lastValid: Candidate[] = [];
  let roundsCompleted = 0;

  for (let round = 1; round <= maxRounds; round += 1) {
    const roundPrompt =
      round === 1 || lastValid.length === 0
        ? prompt
        : [
            "Evaluate the original task and peer proposals below. Return your best final answer.",
            `<task>${sanitizePeerSnippet(prompt)}</task>`,
            ...lastValid.map(
              (c) => `<peer_proposal model="${sanitizePeerSnippet(c.modelId)}">${sanitizePeerSnippet(c.answer)}</peer_proposal>`,
            ),
          ].join("\n");

    const settled = await Promise.allSettled(
      uniqueModels.map((m) => callWithTimeout(call, m, roundPrompt, timeoutMs)),
    );
    roundsCompleted = round;
    const roundValid: Candidate[] = [];
    for (let i = 0; i < settled.length; i += 1) {
      const s = settled[i]!;
      const modelId = uniqueModels[i]!;
      if (s.status === "rejected") {
        errors.push({ modelId, round, error: String(s.reason instanceof Error ? s.reason.message : s.reason) });
        continue;
      }
      if (!validateCandidate(s.value)) {
        errors.push({ modelId, round, error: "invalid or empty candidate response" });
        continue;
      }
      // Enforce caller's model identity so a model cannot spoof another model's vote.
      roundValid.push({ ...s.value, modelId });
    }
    if (roundValid.length > 0) {
      lastValid = roundValid;
      const interim = judgeDetailed(roundValid, opts);
      if (interim.quorumMet && !interim.tied && interim.consensusScore >= 0.75 && round < maxRounds) {
        return { ...interim, roundsCompleted, errors };
      }
    } else if (round === 1) {
      throw new AggregateError(
        errors.map((e) => new Error(`${e.modelId}: ${e.error}`)),
        "all models failed",
      );
    }
  }

  const finalResult = judgeDetailed(lastValid, opts);
  return { ...finalResult, roundsCompleted, errors };
}

export async function debate(
  models: readonly string[],
  prompt: string,
  call: ModelCaller,
  opts?: DebateOptions,
): Promise<Candidate | null> {
  const result = await debateDetailed(models, prompt, call, opts);
  return result.winner;
}
