/**
 * Model integration: OpenAI-compatible chat APIs.
 * Keys ONLY from env / constructor config — never hardcode, never commit.
 * Mock mode when no key (unless mock: false is explicitly requested).
 */
import {
  chooseModel,
  computeActualCostUsd,
  type ModelOption,
  type TaskProfile,
  type TokenUsage,
} from "../cost-optimizer.ts";
import type { Candidate } from "../multi-model-debate.ts";
import { assertSafeExternalUrl, readBodyLimited, readEnvMap } from "./url-safety.ts";

export interface ModelProviderConfig {
  id: string;
  baseUrl: string;
  apiKey?: string;
  models: ModelOption[];
  mock?: boolean;
  allowInsecureLocal?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface ProviderPreset {
  readonly baseUrl: string;
  readonly envKey: string;
  readonly pricingUpdatedAt: string;
  readonly models: readonly ModelOption[];
}

export const PROVIDER_PRESETS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    pricingUpdatedAt: "2025-12-01",
    models: [
      {
        id: "gpt-4o-mini",
        inputCostPer1M: 0.15,
        outputCostPer1M: 0.6,
        cachedInputCostPer1M: 0.075,
        quality: 0.82,
        contextTokens: 128000,
        maxOutputTokens: 16384,
        capabilities: ["tools", "json", "vision"],
      },
      {
        id: "gpt-4o",
        inputCostPer1M: 2.5,
        outputCostPer1M: 10,
        cachedInputCostPer1M: 1.25,
        quality: 0.93,
        contextTokens: 128000,
        maxOutputTokens: 16384,
        capabilities: ["tools", "json", "vision"],
      },
    ],
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    pricingUpdatedAt: "2025-12-01",
    models: [
      {
        id: "gemini-2.0-flash",
        inputCostPer1M: 0.1,
        outputCostPer1M: 0.4,
        cachedInputCostPer1M: 0.025,
        quality: 0.84,
        contextTokens: 1000000,
        maxOutputTokens: 8192,
        capabilities: ["tools", "json", "vision"],
      },
    ],
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    envKey: "DEEPSEEK_API_KEY",
    pricingUpdatedAt: "2025-12-01",
    models: [
      {
        id: "deepseek-chat",
        inputCostPer1M: 0.27,
        outputCostPer1M: 1.1,
        cachedInputCostPer1M: 0.07,
        quality: 0.85,
        contextTokens: 64000,
        maxOutputTokens: 8192,
        capabilities: ["tools", "json"],
      },
    ],
  },
} as const satisfies Record<string, ProviderPreset>;

export type ProviderName = keyof typeof PROVIDER_PRESETS;

export function providerFromEnv(
  name: ProviderName,
  env: Record<string, string | undefined> = readEnvMap(),
): ModelProviderConfig {
  if (!Object.hasOwn(PROVIDER_PRESETS, name)) {
    throw new Error(`unknown provider preset: ${String(name)}`);
  }
  const p = PROVIDER_PRESETS[name];
  const rawKey = env[p.envKey];
  const apiKey = typeof rawKey === "string" && rawKey.trim().length > 0 ? rawKey.trim() : undefined;
  const rawBaseUrl = env[`${name.toUpperCase()}_BASE_URL`];
  const baseUrl =
    typeof rawBaseUrl === "string" && rawBaseUrl.trim().length > 0 ? rawBaseUrl.trim() : p.baseUrl;
  return {
    id: name,
    baseUrl,
    apiKey,
    models: p.models.map((m) => ({
      ...m,
      capabilities: [...m.capabilities],
    })),
    mock: !apiKey,
  };
}

export interface ChatOptions {
  system?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: { type: "text" | "json_object" };
  tools?: readonly unknown[];
  signal?: AbortSignal;
}

export interface ChatResult {
  modelId: string;
  text: string;
  mock: boolean;
  usage?: TokenUsage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseFiniteToken(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function retryDelayMs(res: Response | null, attempt: number): number {
  const retryAfter = res?.headers?.get("retry-after");
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(secs * 1000, 10_000);
    }
  }
  return Math.min(200 * 2 ** attempt, 5_000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mergeSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!external) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([external, timeoutSignal]);
  }
  return external;
}

export class OpenAICompatibleClient {
  readonly id: string;
  readonly baseUrl: string;
  readonly models: readonly ModelOption[];
  readonly #apiKey?: string;
  readonly #explicitMock?: boolean;
  readonly #allowInsecureLocal: boolean;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #fetchFn: typeof fetch;

  constructor(cfg: ModelProviderConfig, fetchFn: typeof fetch = fetch) {
    this.id = cfg.id;
    this.baseUrl = cfg.baseUrl.trim();
    this.models = cfg.models;
    const trimmedKey =
      typeof cfg.apiKey === "string" && cfg.apiKey.trim().length > 0 ? cfg.apiKey.trim() : undefined;
    this.#apiKey = trimmedKey;
    this.#explicitMock = cfg.mock;
    this.#allowInsecureLocal = cfg.allowInsecureLocal ?? false;
    this.#timeoutMs = cfg.timeoutMs ?? 30_000;
    this.#maxRetries = cfg.maxRetries ?? 2;
    this.#fetchFn = fetchFn;

    if (this.#explicitMock === false && !this.#apiKey) {
      throw new Error(`apiKey is required when mock is explicitly false for provider ${this.id}`);
    }
  }

  get isMock(): boolean {
    if (this.#explicitMock === true) return true;
    if (this.#explicitMock === false) return false;
    return !this.#apiKey;
  }

  toJSON(): { id: string; baseUrl: string; isMock: boolean; modelCount: number } {
    return {
      id: this.id,
      baseUrl: this.baseUrl,
      isMock: this.isMock,
      modelCount: this.models.length,
    };
  }

  async chat(
    modelId: string,
    prompt: string,
    systemOrOpts: string | ChatOptions = "You are a helpful agent.",
  ): Promise<ChatResult> {
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error("modelId required");
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("prompt required");
    const opts: ChatOptions =
      typeof systemOrOpts === "string" ? { system: systemOrOpts } : systemOrOpts;
    const system = opts.system ?? "You are a helpful agent.";

    if (this.isMock) {
      return {
        modelId,
        mock: true,
        text: `[MOCK ${this.id}/${modelId}] ${prompt.slice(0, 200)}`,
      };
    }

    const safeBase = assertSafeExternalUrl(this.baseUrl, {
      allowInsecureLocal: this.#allowInsecureLocal,
      label: "model baseUrl",
    });
    const endpoint = `${safeBase.href.replace(/\/$/, "")}/chat/completions`;
    const payload: Record<string, unknown> = {
      model: modelId,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
    };
    if (opts.maxTokens !== undefined) {
      if (!Number.isInteger(opts.maxTokens) || opts.maxTokens <= 0) {
        throw new Error("maxTokens must be a positive integer");
      }
      payload.max_tokens = opts.maxTokens;
    }
    if (opts.temperature !== undefined) {
      if (!Number.isFinite(opts.temperature) || opts.temperature < 0 || opts.temperature > 2) {
        throw new Error("temperature must be 0..2");
      }
      payload.temperature = opts.temperature;
    }
    if (opts.responseFormat) payload.response_format = opts.responseFormat;
    if (opts.tools) payload.tools = opts.tools;

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= this.#maxRetries; attempt += 1) {
      let res: Response;
      try {
        res = await this.#fetchFn(endpoint, {
          method: "POST",
          redirect: "error",
          signal: mergeSignals(this.#timeoutMs, opts.signal),
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.#apiKey}`,
          },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        lastErr = new Error(
          `model API network failure: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (attempt < this.#maxRetries && !opts.signal?.aborted) {
          await sleep(retryDelayMs(null, attempt));
          continue;
        }
        throw lastErr;
      }

      if (!res.ok) {
        const snippet = await readBodyLimited(res, 300);
        const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        lastErr = new Error(`model API ${res.status}: ${snippet}`);
        if (retryable && attempt < this.#maxRetries && !opts.signal?.aborted) {
          await sleep(retryDelayMs(res, attempt));
          continue;
        }
        throw lastErr;
      }

      let data: unknown;
      try {
        data = await res.json();
      } catch {
        throw new Error("model API returned invalid JSON");
      }
      if (!isRecord(data)) throw new Error("model API returned non-object JSON");
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const first = isRecord(choices[0]) ? choices[0] : null;
      const message = first && isRecord(first.message) ? first.message : null;
      const content = message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        throw new Error("model API returned empty content");
      }
      const rawUsage = isRecord(data.usage) ? data.usage : null;
      const usageDetails = rawUsage && isRecord(rawUsage.prompt_tokens_details) ? rawUsage.prompt_tokens_details : null;
      const usage: TokenUsage = {
        inputTokens: parseFiniteToken(rawUsage?.prompt_tokens),
        outputTokens: parseFiniteToken(rawUsage?.completion_tokens),
        cachedInputTokens: parseFiniteToken(usageDetails?.cached_tokens),
      };
      return { modelId, mock: false, text: content, usage };
    }
    throw lastErr ?? new Error("model API failed");
  }

  /** Cost-optimizer wired: pick cheapest quality-safe model, cap max_tokens, report actual cost. */
  async chatCheapest(
    prompt: string,
    task: TaskProfile,
    opts?: Omit<ChatOptions, "maxTokens">,
  ): Promise<ChatResult & { estimatedCostUsd: number; actualCostUsd?: number; reason: string }> {
    const choice = chooseModel(this.models, task);
    if (!choice) throw new Error("no model meets quality floor/budget — relax explicitly");
    const maxTokens =
      task.estimatedOutputTokens > 0 ? Math.max(1, Math.floor(task.estimatedOutputTokens)) : undefined;
    const r = await this.chat(choice.model.id, prompt, { ...opts, maxTokens });
    const actualCostUsd = r.usage ? computeActualCostUsd(choice.model, r.usage) : undefined;
    return {
      ...r,
      estimatedCostUsd: choice.estimatedCostUsd,
      ...(actualCostUsd !== undefined ? { actualCostUsd } : {}),
      reason: choice.reason,
    };
  }

  /** Multi-model debate caller adapter. Rejects empty outputs instead of voting "". */
  debateCaller(
    confidenceExtractor?: (result: ChatResult) => number,
  ): (modelId: string, prompt: string, signal?: AbortSignal) => Promise<Candidate> {
    return async (modelId: string, prompt: string, signal?: AbortSignal): Promise<Candidate> => {
      const r = await this.chat(modelId, prompt, { signal });
      if (!r.text.trim()) throw new Error(`model ${modelId} returned empty answer`);
      const confidence = confidenceExtractor
        ? confidenceExtractor(r)
        : r.mock
          ? 0.5
          : 0.75;
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        throw new Error(`invalid confidence score for ${modelId}`);
      }
      return { modelId, answer: r.text, confidence };
    };
  }
}
