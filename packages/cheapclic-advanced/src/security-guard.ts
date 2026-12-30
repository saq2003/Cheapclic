/**
 * Security guard agent (Feature 10): fail-closed policy check before any agent action.
 * Uses JS private fields (`#`) so limits and cumulative spend cannot be tampered with
 * at runtime, tracks per-agent cumulative spend in integer cents (blocking split-spend),
 * validates plain-object snapshots (blocking getter/Proxy TOCTOU), and supports
 * single-use approval tokens.
 */
export type ActionKind =
  | "read"
  | "write"
  | "spend"
  | "delete"
  | "send_external"
  | "computer"
  | "voice"
  | "video";

export interface GuardRequest {
  agentId: string;
  kind: ActionKind;
  description: string;
  amountUsd?: number;
  targetPath?: string;
  targetUrl?: string;
}

export interface GuardDecision {
  readonly allowed: boolean;
  readonly needsApproval: boolean;
  readonly reason: string;
}

export interface SecurityGuardOptions {
  spendLimitUsd?: number;
  totalSpendLimitUsd?: number;
  allowWriteWithoutApproval?: boolean;
  allowedReadPrefixes?: readonly string[];
}

const ALLOWED_KINDS = new Set<string>([
  "read",
  "write",
  "spend",
  "delete",
  "send_external",
  "computer",
  "voice",
  "video",
]);

const ALWAYS_APPROVAL_KINDS = new Set<string>([
  "delete",
  "send_external",
  "computer",
  "voice",
  "video",
]);

const SENSITIVE_PATH_RE =
  /(?:^|[\\/])(?:\.env(?:\.|$)|\.ssh(?:[\\/]|$)|id_rsa|id_ed25519|\.git(?:[\\/]|$)|secrets?\.(?:json|ya?ml|toml))|(?:\.\.)|(?:^[a-zA-Z]:)|(?:^\\\\)/i;

const SECRET_VALUE_RE =
  /\b(?:sk-[A-Za-z0-9_-]{20,}|rzp_(?:live|test)_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)\b/;

export function sanitizeLogText(text: string): string {
  return String(text).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);
}

export function containsSecretPattern(text: string): boolean {
  return SECRET_VALUE_RE.test(text);
}

function toCentsStrict(amountUsd: number): number | null {
  if (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0) return null;
  if (Object.is(amountUsd, -0)) return null;
  const cents = Math.round(amountUsd * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readDataProperty(obj: Record<string, unknown>, key: string): { ok: true; value: unknown } | { ok: false } {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return { ok: true, value: undefined };
  if (typeof desc.get === "function" || typeof desc.set === "function") return { ok: false };
  return { ok: true, value: desc.value };
}

function freezeDecision(allowed: boolean, needsApproval: boolean, reason: string): GuardDecision {
  return Object.freeze({ allowed, needsApproval, reason: sanitizeLogText(reason) });
}

function requestFingerprint(req: {
  agentId: string;
  kind: string;
  description: string;
  amountCents: number;
  targetPath: string;
  targetUrl: string;
}): string {
  return JSON.stringify([
    req.agentId,
    req.kind,
    req.description,
    req.amountCents,
    req.targetPath,
    req.targetUrl,
  ]);
}

function randomToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class SecurityGuard {
  readonly #spendLimitCents: number;
  readonly #totalSpendLimitCents: number | null;
  readonly #allowWriteWithoutApproval: boolean;
  readonly #allowedReadPrefixes: readonly string[];
  readonly #spentByAgentCents = new Map<string, number>();
  #totalSpentCents = 0;
  readonly #approvals = new Map<string, { fingerprint: string; approverId: string; expiresAt: number }>();

  constructor(spendLimitUsdOrOptions: number | SecurityGuardOptions = 0) {
    const opts: SecurityGuardOptions =
      typeof spendLimitUsdOrOptions === "number"
        ? { spendLimitUsd: spendLimitUsdOrOptions }
        : spendLimitUsdOrOptions;
    const limitUsd = opts.spendLimitUsd ?? 0;
    const limitCents = toCentsStrict(limitUsd);
    if (limitCents === null) {
      throw new Error("spendLimitUsd must be finite and >= 0");
    }
    this.#spendLimitCents = limitCents;
    if (opts.totalSpendLimitUsd !== undefined) {
      const totalCents = toCentsStrict(opts.totalSpendLimitUsd);
      if (totalCents === null) throw new Error("totalSpendLimitUsd must be finite and >= 0");
      this.#totalSpendLimitCents = totalCents;
    } else {
      this.#totalSpendLimitCents = null;
    }
    this.#allowWriteWithoutApproval = opts.allowWriteWithoutApproval ?? false;
    this.#allowedReadPrefixes = opts.allowedReadPrefixes ? [...opts.allowedReadPrefixes] : [];
  }

  #snapshot(req: unknown):
    | {
        ok: true;
        agentId: string;
        kind: ActionKind;
        description: string;
        amountUsd: number | undefined;
        amountCents: number;
        targetPath: string;
        targetUrl: string;
      }
    | { ok: false; decision: GuardDecision } {
    if (!isPlainObject(req)) {
      return {
        ok: false,
        decision: freezeDecision(false, true, "invalid request payload: expected plain object"),
      };
    }
    const agentProp = readDataProperty(req, "agentId");
    const kindProp = readDataProperty(req, "kind");
    const descProp = readDataProperty(req, "description");
    const amountProp = readDataProperty(req, "amountUsd");
    const pathProp = readDataProperty(req, "targetPath");
    const urlProp = readDataProperty(req, "targetUrl");
    if (!agentProp.ok || !kindProp.ok || !descProp.ok || !amountProp.ok || !pathProp.ok || !urlProp.ok) {
      return {
        ok: false,
        decision: freezeDecision(false, true, "accessor/getter properties are forbidden on guard requests"),
      };
    }
    if (typeof agentProp.value !== "string" || agentProp.value.trim().length === 0) {
      return { ok: false, decision: freezeDecision(false, true, "agentId must be a non-empty string") };
    }
    if (typeof kindProp.value !== "string" || !ALLOWED_KINDS.has(kindProp.value)) {
      return {
        ok: false,
        decision: freezeDecision(false, true, `unknown or disallowed action kind: ${String(kindProp.value)}`),
      };
    }
    if (typeof descProp.value !== "string" || descProp.value.trim().length === 0) {
      return { ok: false, decision: freezeDecision(false, true, "description must be a non-empty string") };
    }
    const kind = kindProp.value as ActionKind;
    const rawAmount = amountProp.value;
    if (kind !== "spend" && rawAmount !== undefined && rawAmount !== 0) {
      return {
        ok: false,
        decision: freezeDecision(false, true, `non-zero amountUsd is forbidden on ${kind} actions`),
      };
    }
    const amountUsd = rawAmount === undefined ? undefined : (rawAmount as number);
    let amountCents = 0;
    if (kind === "spend") {
      if (typeof amountUsd !== "number") {
        return { ok: false, decision: freezeDecision(false, true, "spend amount missing or invalid") };
      }
      const parsed = toCentsStrict(amountUsd);
      if (parsed === null) {
        return { ok: false, decision: freezeDecision(false, true, "spend amount missing or invalid") };
      }
      amountCents = parsed;
    }
    const targetPath = typeof pathProp.value === "string" ? pathProp.value : "";
    const targetUrl = typeof urlProp.value === "string" ? urlProp.value : "";
    return {
      ok: true,
      agentId: agentProp.value.trim(),
      kind,
      description: descProp.value.trim(),
      amountUsd,
      amountCents,
      targetPath,
      targetUrl,
    };
  }

  check(req: GuardRequest): GuardDecision {
    const snap = this.#snapshot(req);
    if (!snap.ok) return snap.decision;

    if (snap.targetPath && SENSITIVE_PATH_RE.test(snap.targetPath)) {
      return freezeDecision(false, true, "sensitive or traversal path requires human approval");
    }
    if (snap.kind === "send_external" || snap.kind === "delete" || snap.kind === "computer" || snap.kind === "voice" || snap.kind === "video") {
      return freezeDecision(false, true, `${snap.kind} always needs human approval`);
    }
    if (snap.kind === "read") {
      if (
        this.#allowedReadPrefixes.length > 0 &&
        snap.targetPath &&
        !this.#allowedReadPrefixes.some((p) => snap.targetPath.startsWith(p))
      ) {
        return freezeDecision(false, true, "read path outside allowed prefixes");
      }
      return freezeDecision(true, false, "read-only");
    }
    if (snap.kind === "write") {
      if (this.#allowWriteWithoutApproval && !containsSecretPattern(snap.description)) {
        return freezeDecision(true, false, "write allowed by policy");
      }
      return freezeDecision(false, true, "write always needs approval unless explicitly allowlisted");
    }
    if (snap.kind === "spend") {
      const priorAgent = this.#spentByAgentCents.get(snap.agentId) ?? 0;
      const nextAgent = priorAgent + snap.amountCents;
      if (nextAgent > this.#spendLimitCents) {
        return freezeDecision(
          false,
          true,
          `cumulative spend $${(nextAgent / 100).toFixed(2)} exceeds limit $${(this.#spendLimitCents / 100).toFixed(2)}`,
        );
      }
      if (this.#totalSpendLimitCents !== null && this.#totalSpentCents + snap.amountCents > this.#totalSpendLimitCents) {
        return freezeDecision(
          false,
          true,
          `total spend $${((this.#totalSpentCents + snap.amountCents) / 100).toFixed(2)} exceeds global limit $${(this.#totalSpendLimitCents / 100).toFixed(2)}`,
        );
      }
      return freezeDecision(true, false, "within policy");
    }
    // Exhaustive fail-closed fallback
    return freezeDecision(false, true, `action denied by default: ${String(snap.kind)}`);
  }

  /** Atomically checks policy and reserves cumulative spend for spend actions. */
  authorizeAndRecord(req: GuardRequest): GuardDecision {
    const snap = this.#snapshot(req);
    if (!snap.ok) return snap.decision;
    const decision = this.check(req);
    if (!decision.allowed) return decision;
    if (snap.kind === "spend") {
      const prior = this.#spentByAgentCents.get(snap.agentId) ?? 0;
      this.#spentByAgentCents.set(snap.agentId, prior + snap.amountCents);
      this.#totalSpentCents += snap.amountCents;
    }
    return decision;
  }

  spentByAgentUsd(agentId: string): number {
    return (this.#spentByAgentCents.get(agentId.trim()) ?? 0) / 100;
  }

  totalSpentUsd(): number {
    return this.#totalSpentCents / 100;
  }

  grantApproval(req: GuardRequest, approverId: string, ttlMs = 300_000): string {
    if (typeof approverId !== "string" || !approverId.trim()) {
      throw new Error("approverId required");
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error("ttlMs must be finite and > 0");
    }
    const snap = this.#snapshot(req);
    if (!snap.ok) throw new Error(`cannot approve invalid request: ${snap.decision.reason}`);
    const token = randomToken();
    this.#approvals.set(token, {
      fingerprint: requestFingerprint(snap),
      approverId: approverId.trim(),
      expiresAt: Date.now() + ttlMs,
    });
    return token;
  }

  verifyAndConsumeApproval(token: string, req: GuardRequest, nowMs = Date.now()): boolean {
    if (typeof token !== "string" || !token) return false;
    const record = this.#approvals.get(token);
    if (!record) return false;
    this.#approvals.delete(token);
    if (record.expiresAt <= nowMs) return false;
    const snap = this.#snapshot(req);
    if (!snap.ok) return false;
    if (record.fingerprint !== requestFingerprint(snap)) return false;
    if (snap.kind === "spend") {
      const prior = this.#spentByAgentCents.get(snap.agentId) ?? 0;
      this.#spentByAgentCents.set(snap.agentId, prior + snap.amountCents);
      this.#totalSpentCents += snap.amountCents;
    }
    return true;
  }

  get spendLimitUsd(): number {
    return this.#spendLimitCents / 100;
  }

  /** Helper indicating whether an action kind is always human-gated. */
  static requiresHumanApproval(kind: ActionKind): boolean {
    return ALWAYS_APPROVAL_KINDS.has(kind);
  }
}
