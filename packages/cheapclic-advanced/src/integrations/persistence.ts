/**
 * Browser-safe persistence interfaces and implementations:
 * MemoryKv, LocalStorageKv, JsonFileKv (injected I/O), and tenant-scoped NamespacedKv.
 * For Node filesystem access with symlink/path-traversal protection, import
 * `nodeJsonFileKv` from "@cheapclic/advanced/node".
 */
export interface KvStore {
  get<T>(k: string): Promise<T | null>;
  set<T>(k: string, v: T): Promise<void>;
  delete(k: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertValidKey(k: string): string {
  if (typeof k !== "string" || k.trim().length === 0) {
    throw new Error("storage key must be a non-empty string");
  }
  if (FORBIDDEN_KEYS.has(k)) {
    throw new Error(`forbidden storage key: ${k}`);
  }
  return k;
}

function isErrnoCode(err: unknown, code: string): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === code);
}

export class MemoryKv implements KvStore {
  private m = new Map<string, string>();

  async get<T>(k: string): Promise<T | null> {
    const key = assertValidKey(k);
    const v = this.m.get(key);
    return v !== undefined ? (JSON.parse(v) as T) : null;
  }

  async set<T>(k: string, v: T): Promise<void> {
    const key = assertValidKey(k);
    if (v === undefined) throw new Error("cannot store undefined");
    this.m.set(key, JSON.stringify(v));
  }

  async delete(k: string): Promise<void> {
    this.m.delete(assertValidKey(k));
  }

  async keys(): Promise<string[]> {
    return [...this.m.keys()];
  }
}

export class LocalStorageKv implements KvStore {
  prefix: string;
  private ls: StorageLike | undefined;

  constructor(prefix = "cheapclic:", ls?: StorageLike) {
    this.prefix = prefix;
    this.ls =
      ls ??
      ((globalThis as { localStorage?: StorageLike }).localStorage);
  }

  private need(): StorageLike {
    if (!this.ls) throw new Error("localStorage unavailable");
    return this.ls;
  }

  async get<T>(k: string): Promise<T | null> {
    const key = assertValidKey(k);
    const raw = this.need().getItem(this.prefix + key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch (err) {
      throw new Error(`corrupt localStorage value for ${key}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async set<T>(k: string, v: T): Promise<void> {
    const key = assertValidKey(k);
    if (v === undefined) throw new Error("cannot store undefined");
    this.need().setItem(this.prefix + key, JSON.stringify(v));
  }

  async delete(k: string): Promise<void> {
    this.need().removeItem(this.prefix + assertValidKey(k));
  }

  async keys(): Promise<string[]> {
    const ls = this.need();
    const out: string[] = [];
    for (let i = 0; i < ls.length; i += 1) {
      const k = ls.key(i);
      if (k !== null && k.startsWith(this.prefix)) {
        out.push(k.slice(this.prefix.length));
      }
    }
    return out;
  }
}

/**
 * Injected-I/O JSON file KV store with serialized async mutex, null-prototype
 * storage (immune to __proto__/toString collisions), and ENOENT-only empty fallback.
 */
export class JsonFileKv implements KvStore {
  readonly path: string;
  private readonly io: {
    read: (p: string) => Promise<string>;
    write: (p: string, s: string) => Promise<void>;
  };
  private queue: Promise<void> = Promise.resolve();

  constructor(
    filePath: string,
    io: {
      read: (p: string) => Promise<string>;
      write: (p: string, s: string) => Promise<void>;
    },
  ) {
    this.path = filePath;
    this.io = io;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(): Promise<Record<string, unknown>> {
    let raw: string;
    try {
      raw = await this.io.read(this.path);
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) return Object.create(null) as Record<string, unknown>;
      throw err;
    }
    if (!raw.trim()) return Object.create(null) as Record<string, unknown>;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("kv file is not a JSON object");
    }
    const clean = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!FORBIDDEN_KEYS.has(k)) {
        Object.defineProperty(clean, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return clean;
  }

  private async save(d: Record<string, unknown>): Promise<void> {
    await this.io.write(this.path, JSON.stringify(d, null, 2));
  }

  async get<T>(k: string): Promise<T | null> {
    const key = assertValidKey(k);
    const d = await this.load();
    return Object.hasOwn(d, key) ? (d[key] as T) : null;
  }

  async set<T>(k: string, v: T): Promise<void> {
    const key = assertValidKey(k);
    if (v === undefined) throw new Error("cannot store undefined");
    return this.withLock(async () => {
      const d = await this.load();
      Object.defineProperty(d, key, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      await this.save(d);
    });
  }

  async delete(k: string): Promise<void> {
    const key = assertValidKey(k);
    return this.withLock(async () => {
      const d = await this.load();
      delete d[key];
      await this.save(d);
    });
  }

  async keys(): Promise<string[]> {
    return Object.keys(await this.load());
  }
}

/** Wraps any KvStore under a strict company/tenant namespace prefix. */
export function scopeKv(kv: KvStore, companyId: string): KvStore {
  const cleanCompany = companyId.trim();
  if (!cleanCompany || cleanCompany.includes(":")) {
    throw new Error("companyId must be non-empty and must not contain ':'");
  }
  const prefix = `company:${cleanCompany}:`;
  return {
    get: (k) => kv.get(`${prefix}${assertValidKey(k)}`),
    set: (k, v) => kv.set(`${prefix}${assertValidKey(k)}`, v),
    delete: (k) => kv.delete(`${prefix}${assertValidKey(k)}`),
    async keys() {
      const all = await kv.keys();
      return all.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    },
  };
}
