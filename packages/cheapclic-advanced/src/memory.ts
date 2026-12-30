/**
 * Memory system (Feature 4): company-scoped keyed facts with bounded LRU eviction,
 * optional TTL, ranked multi-word recall, serialization, and async store contract.
 */
import type { KvStore } from "./integrations/persistence.ts";

export interface MemoryFact {
  readonly key: string;
  readonly value: string;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly companyId?: string;
  readonly agentId?: string;
  readonly expiresAt?: string;
}

export interface AgentMemoryOptions {
  companyId?: string;
  agentId?: string;
  maxFacts?: number;
  ttlMs?: number;
}

export interface RecallOptions {
  limit?: number;
  tags?: readonly string[];
  companyId?: string;
  nowMs?: number;
}

export interface MemoryStore {
  remember(key: string, value: string, tags?: readonly string[]): Promise<void>;
  recall(query: string, opts?: RecallOptions): Promise<MemoryFact[]>;
  forget(key: string): Promise<boolean>;
  size(): Promise<number>;
}

function normalizeKey(key: string): string {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new Error("memory key must be a non-empty string");
  }
  return key.trim();
}

function normalizeTags(tags: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== "string") continue;
    const clean = t.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  }
  return out;
}

function cloneFact(fact: MemoryFact): MemoryFact {
  return { ...fact, tags: [...fact.tags] };
}

function isExpired(fact: MemoryFact, nowMs: number): boolean {
  if (!fact.expiresAt) return false;
  const exp = Date.parse(fact.expiresAt);
  return Number.isFinite(exp) && exp <= nowMs;
}

function scoreFact(fact: MemoryFact, terms: readonly string[]): number {
  const keyLower = fact.key.toLowerCase();
  const valLower = fact.value.toLowerCase();
  const tagLowers = fact.tags.map((t) => t.toLowerCase());
  let score = 0;
  for (const term of terms) {
    let matched = false;
    if (keyLower === term) {
      score += 10;
      matched = true;
    } else if (keyLower.startsWith(term)) {
      score += 6;
      matched = true;
    } else if (keyLower.includes(term)) {
      score += 4;
      matched = true;
    }
    if (tagLowers.some((t) => t === term || t.includes(term))) {
      score += 3;
      matched = true;
    }
    if (valLower.includes(term)) {
      score += 1;
      matched = true;
    }
    if (!matched) return 0;
  }
  return score;
}

export class AgentMemory {
  private facts = new Map<string, MemoryFact>();
  private readonly companyId?: string;
  private readonly agentId?: string;
  private readonly maxFacts: number;
  private readonly defaultTtlMs?: number;

  constructor(opts: AgentMemoryOptions = {}) {
    if (opts.maxFacts !== undefined && (!Number.isInteger(opts.maxFacts) || opts.maxFacts < 1)) {
      throw new Error("maxFacts must be a positive integer");
    }
    if (opts.ttlMs !== undefined && (!Number.isFinite(opts.ttlMs) || opts.ttlMs <= 0)) {
      throw new Error("ttlMs must be finite and > 0");
    }
    this.companyId = opts.companyId?.trim() || undefined;
    this.agentId = opts.agentId?.trim() || undefined;
    this.maxFacts = opts.maxFacts ?? 10_000;
    this.defaultTtlMs = opts.ttlMs;
  }

  remember(
    key: string,
    value: string,
    tags: readonly string[] = [],
    opts?: { ttlMs?: number; nowMs?: number },
  ): void {
    const cleanKey = normalizeKey(key);
    if (typeof value !== "string") throw new Error("memory value must be a string");
    const nowMs = opts?.nowMs ?? Date.now();
    const ttlMs = opts?.ttlMs ?? this.defaultTtlMs;
    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new Error("ttlMs must be finite and > 0");
    }
    const fact: MemoryFact = {
      key: cleanKey,
      value,
      tags: normalizeTags(tags),
      updatedAt: new Date(nowMs).toISOString(),
      ...(this.companyId ? { companyId: this.companyId } : {}),
      ...(this.agentId ? { agentId: this.agentId } : {}),
      ...(ttlMs !== undefined ? { expiresAt: new Date(nowMs + ttlMs).toISOString() } : {}),
    };
    // Re-insert so Map iteration order tracks recency for LRU eviction.
    if (this.facts.has(cleanKey)) this.facts.delete(cleanKey);
    this.facts.set(cleanKey, fact);
    this.pruneExpired(nowMs);
    while (this.facts.size > this.maxFacts) {
      const oldest = this.facts.keys().next();
      if (oldest.done) break;
      this.facts.delete(oldest.value);
    }
  }

  get(key: string, nowMs = Date.now()): MemoryFact | null {
    const cleanKey = normalizeKey(key);
    const fact = this.facts.get(cleanKey);
    if (!fact) return null;
    if (isExpired(fact, nowMs)) {
      this.facts.delete(cleanKey);
      return null;
    }
    // Touch for LRU order
    this.facts.delete(cleanKey);
    this.facts.set(cleanKey, fact);
    return cloneFact(fact);
  }

  has(key: string, nowMs = Date.now()): boolean {
    return this.get(key, nowMs) !== null;
  }

  keys(nowMs = Date.now()): string[] {
    this.pruneExpired(nowMs);
    return [...this.facts.keys()];
  }

  recall(query: string, opts: RecallOptions = {}): MemoryFact[] {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q) return [];
    const nowMs = opts.nowMs ?? Date.now();
    const terms = q.split(/\s+/).filter(Boolean);
    const filterTags = opts.tags ? normalizeTags(opts.tags).map((t) => t.toLowerCase()) : null;
    const requestedCompany = opts.companyId?.trim();
    if (requestedCompany && this.companyId && requestedCompany !== this.companyId) {
      return [];
    }

    const scored: Array<{ fact: MemoryFact; score: number; updatedMs: number }> = [];
    for (const fact of this.facts.values()) {
      if (isExpired(fact, nowMs)) continue;
      if (requestedCompany && fact.companyId !== requestedCompany) continue;
      if (filterTags && filterTags.length > 0) {
        const factTags = fact.tags.map((t) => t.toLowerCase());
        if (!filterTags.every((ft) => factTags.includes(ft))) continue;
      }
      const score = scoreFact(fact, terms);
      if (score > 0) {
        scored.push({ fact, score, updatedMs: Date.parse(fact.updatedAt) || 0 });
      }
    }
    scored.sort((a, b) => b.score - a.score || b.updatedMs - a.updatedMs);
    const limit = opts.limit !== undefined && Number.isInteger(opts.limit) && opts.limit > 0
      ? opts.limit
      : scored.length;
    return scored.slice(0, limit).map((s) => cloneFact(s.fact));
  }

  forget(key: string): boolean {
    return this.facts.delete(normalizeKey(key));
  }

  clear(): void {
    this.facts.clear();
  }

  pruneExpired(nowMs = Date.now()): number {
    let removed = 0;
    for (const [k, fact] of this.facts.entries()) {
      if (isExpired(fact, nowMs)) {
        this.facts.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.facts.size;
  }

  toJSON(): { version: 1; companyId?: string; agentId?: string; facts: MemoryFact[] } {
    return {
      version: 1,
      ...(this.companyId ? { companyId: this.companyId } : {}),
      ...(this.agentId ? { agentId: this.agentId } : {}),
      facts: [...this.facts.values()].map(cloneFact),
    };
  }

  static fromJSON(raw: unknown, opts: AgentMemoryOptions = {}): AgentMemory {
    const items = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { facts?: unknown }).facts)
        ? (raw as { facts: unknown[] }).facts
        : null;
    if (!items) throw new Error("invalid serialized memory payload");
    const mem = new AgentMemory(opts);
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      const f = entry as Partial<MemoryFact>;
      if (typeof f.key !== "string" || !f.key.trim() || typeof f.value !== "string") continue;
      if (opts.companyId && f.companyId && f.companyId !== opts.companyId) continue;
      const remainingTtl =
        f.expiresAt && Number.isFinite(Date.parse(f.expiresAt))
          ? Date.parse(f.expiresAt) - Date.now()
          : undefined;
      if (remainingTtl !== undefined && remainingTtl <= 0) continue;
      mem.remember(f.key, f.value, Array.isArray(f.tags) ? f.tags : [], {
        ttlMs: remainingTtl,
        nowMs: f.updatedAt && Number.isFinite(Date.parse(f.updatedAt)) ? Date.parse(f.updatedAt) : Date.now(),
      });
    }
    return mem;
  }
}

export class InMemoryMemoryStore implements MemoryStore {
  private readonly inner: AgentMemory;
  constructor(opts: AgentMemoryOptions = {}) {
    this.inner = new AgentMemory(opts);
  }
  async remember(key: string, value: string, tags: readonly string[] = []): Promise<void> {
    this.inner.remember(key, value, tags);
  }
  async recall(query: string, opts?: RecallOptions): Promise<MemoryFact[]> {
    return this.inner.recall(query, opts);
  }
  async forget(key: string): Promise<boolean> {
    return this.inner.forget(key);
  }
  async size(): Promise<number> {
    return this.inner.size;
  }
}

export class KvMemoryStore implements MemoryStore {
  private readonly kv: KvStore;
  private readonly storageKey: string;
  private readonly opts: AgentMemoryOptions;

  constructor(kv: KvStore, companyId: string, opts: Omit<AgentMemoryOptions, "companyId"> = {}) {
    const cleanCompany = companyId.trim();
    if (!cleanCompany) throw new Error("companyId required for KvMemoryStore");
    this.kv = kv;
    this.storageKey = `memory:${cleanCompany}${opts.agentId ? `:${opts.agentId.trim()}` : ""}`;
    this.opts = { ...opts, companyId: cleanCompany };
  }

  private async load(): Promise<AgentMemory> {
    const raw = await this.kv.get<unknown>(this.storageKey);
    if (!raw) return new AgentMemory(this.opts);
    return AgentMemory.fromJSON(raw, this.opts);
  }

  async remember(key: string, value: string, tags: readonly string[] = []): Promise<void> {
    const mem = await this.load();
    mem.remember(key, value, tags);
    await this.kv.set(this.storageKey, mem.toJSON());
  }

  async recall(query: string, opts?: RecallOptions): Promise<MemoryFact[]> {
    const mem = await this.load();
    return mem.recall(query, { ...opts, companyId: this.opts.companyId });
  }

  async forget(key: string): Promise<boolean> {
    const mem = await this.load();
    const removed = mem.forget(key);
    if (removed) await this.kv.set(this.storageKey, mem.toJSON());
    return removed;
  }

  async size(): Promise<number> {
    const mem = await this.load();
    return mem.size;
  }
}
