/**
 * Store integration (Feature 3 live): static storefront generator +
 * generic REST commerce adapter. No credentials in code — env/config only.
 */
import type { Business, Product, StoreAdapter } from "../auto-business.ts";
import { UPI_ID_PATTERN } from "./payment.ts";
import { assertSafeExternalUrl, assertSafeRedirectUrl, readBodyLimited, readEnvMap } from "./url-safety.ts";

const esc = (s: string): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SAFE_BUSINESS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function assertSafeBusinessId(id: string): string {
  if (typeof id !== "string" || !SAFE_BUSINESS_ID_RE.test(id) || id.includes("..")) {
    throw new Error("invalid business id for path");
  }
  return id;
}

export interface StorefrontOptions {
  currency?: string;
  upiId?: string;
  /** Required when currency is USD and generating INR UPI links without product.priceInr. */
  inrPerUsd?: number;
  /** Optional external checkout URL factory when UPI is not used. */
  checkoutUrl?: (product: Product, business: Business) => string;
}

function resolveUpiAmountInr(p: Product, opts: StorefrontOptions): number | null {
  if (p.priceInr !== undefined) {
    return Number.isFinite(p.priceInr) && Math.round(p.priceInr * 100) > 0 ? p.priceInr : null;
  }
  if (opts.currency === "INR" || opts.currency === "₹") {
    return Number.isFinite(p.priceUsd) && Math.round(p.priceUsd * 100) > 0 ? p.priceUsd : null;
  }
  if (opts.inrPerUsd !== undefined) {
    if (!Number.isFinite(opts.inrPerUsd) || opts.inrPerUsd <= 0) {
      throw new Error("inrPerUsd must be finite and > 0");
    }
    const converted = p.priceUsd * opts.inrPerUsd;
    return Number.isFinite(converted) && Math.round(converted * 100) > 0 ? converted : null;
  }
  return null;
}

export function renderStorefrontHtml(b: Business, opts: StorefrontOptions = {}): string {
  const curLabel = esc(opts.currency ?? "$");
  const validatedUpi = opts.upiId !== undefined ? opts.upiId.trim() : undefined;
  if (validatedUpi !== undefined && !UPI_ID_PATTERN.test(validatedUpi)) {
    throw new Error("invalid UPI id");
  }

  const cards = b.products
    .map((p) => {
      const displayPrice = Number.isFinite(p.priceUsd) ? p.priceUsd.toFixed(2) : "0.00";
      const stockNum = Number.isInteger(p.stock) && p.stock > 0 ? p.stock : 0;
      const inrAmount = validatedUpi ? resolveUpiAmountInr(p, opts) : null;

      let ctaHtml: string;
      if (stockNum <= 0) {
        ctaHtml = `<button disabled>Out of stock</button>`;
      } else if (validatedUpi && inrAmount !== null) {
        const q = new URLSearchParams({
          pa: validatedUpi,
          pn: b.name,
          am: inrAmount.toFixed(2),
          cu: "INR",
          tn: p.name,
        });
        ctaHtml = `<a class="buy" href="upi://pay?${esc(q.toString())}">Buy with UPI</a>`;
      } else if (opts.checkoutUrl) {
        const safeHref = assertSafeRedirectUrl(opts.checkoutUrl(p, b), "checkout URL").href;
        ctaHtml = `<a class="buy" href="${esc(safeHref)}">Buy</a>`;
      } else {
        ctaHtml = `<button disabled title="Configure UPI INR pricing or checkoutUrl">Checkout unavailable</button>`;
      }

      return `<article class="card"><h3>${esc(p.name)}</h3><p class="price">${curLabel}${displayPrice}</p><p>${stockNum > 0 ? `In stock: ${esc(String(stockNum))}` : "Out of stock"}</p>${ctaHtml}</article>`;
    })
    .join("\n");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(b.name)} — Cheapclic Store</title><style>body{font-family:system-ui;background:#0b0b0f;color:#f5efe0;margin:0;padding:32px}h1{font-size:40px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}.card{background:#17171f;border:1px solid #2a2a35;border-radius:16px;padding:20px}.price{font-size:24px;font-weight:700}.buy,button{display:inline-block;background:#7c5cff;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;border:0}button:disabled{opacity:.5;cursor:not-allowed}</style></head><body><h1>${esc(b.name)}</h1><p>Powered by Cheapclic Auto Business</p><div class="grid">${cards || "<p>No products yet.</p>"}</div></body></html>`;
}

export interface StaticStoreOptions extends StorefrontOptions {
  outDir?: string;
  publicUrl?: string;
}

/** Writes a real index.html via injected writer (fs in Node, download in browser). */
export class StaticStoreAdapter implements StoreAdapter {
  private readonly writeFile: (path: string, html: string) => Promise<void>;
  private readonly opts: StaticStoreOptions;

  constructor(
    writeFile: (path: string, html: string) => Promise<void>,
    opts: StaticStoreOptions = {},
  ) {
    this.writeFile = writeFile;
    this.opts = opts;
  }

  async buildStore(b: Business): Promise<{ url: string }> {
    const safeId = assertSafeBusinessId(b.id);
    const rawDir = (this.opts.outDir ?? `store/${safeId}`).replace(/\/+$/, "");
    const dir = rawDir || `store/${safeId}`;
    const publicUrl = this.opts.publicUrl
      ? assertSafeRedirectUrl(this.opts.publicUrl, "publicUrl").href
      : `${dir}/index.html`;
    await this.writeFile(`${dir}/index.html`, renderStorefrontHtml(b, this.opts));
    return { url: publicUrl };
  }

  async publishProduct(b: Business, p: Product): Promise<void> {
    const idx = b.products.findIndex((x) => x.id === p.id);
    const nextProducts =
      idx === -1
        ? [...b.products, { ...p }]
        : b.products.map((x, i) => (i === idx ? { ...p } : x));
    await this.buildStore({ ...b, products: nextProducts });
  }
}

export interface RestCommerceConfig {
  baseUrl?: string;
  apiKey?: string;
  allowInsecureLocal?: boolean;
  timeoutMs?: number;
}

/** Generic REST commerce (Shopify/Woo/custom behind your own API gateway). */
export class RestCommerceAdapter implements StoreAdapter {
  private readonly baseUrl?: string;
  readonly #apiKey?: string;
  private readonly allowInsecureLocal: boolean;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: RestCommerceConfig = {}, fetchFn: typeof fetch = fetch) {
    const trimmedBase =
      typeof cfg.baseUrl === "string" && cfg.baseUrl.trim().length > 0 ? cfg.baseUrl.trim() : undefined;
    const trimmedKey =
      typeof cfg.apiKey === "string" && cfg.apiKey.trim().length > 0 ? cfg.apiKey.trim() : undefined;
    this.baseUrl = trimmedBase;
    this.#apiKey = trimmedKey;
    this.allowInsecureLocal = cfg.allowInsecureLocal ?? false;
    this.timeoutMs = cfg.timeoutMs ?? 20_000;
    this.fetchFn = fetchFn;
  }

  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    if (!this.baseUrl) return { mock: true, path, body };
    const safeBase = assertSafeExternalUrl(this.baseUrl, {
      allowInsecureLocal: this.allowInsecureLocal,
      label: "commerce baseUrl",
    });
    const res = await this.fetchFn(`${safeBase.href.replace(/\/$/, "")}${path}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        "content-type": "application/json",
        ...(this.#apiKey ? { authorization: `Bearer ${this.#apiKey}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const snippet = await readBodyLimited(res, 200);
      throw new Error(`commerce API ${res.status}: ${snippet}`);
    }
    if (res.status === 204) return { ok: true };
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new Error("commerce API returned invalid JSON");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("commerce API returned non-object JSON");
    }
    return data as Record<string, unknown>;
  }

  async buildStore(b: Business): Promise<{ url: string }> {
    const safeId = assertSafeBusinessId(b.id);
    const r = await this.post("/stores", { id: safeId, name: b.name });
    if (r.mock === true) return { url: `mock://store/${safeId}` };
    if (typeof r.url !== "string" || !r.url.trim()) {
      throw new Error("commerce API response missing storefront url");
    }
    return { url: assertSafeRedirectUrl(r.url, "storefront url").href };
  }

  async publishProduct(b: Business, p: Product): Promise<void> {
    const safeId = assertSafeBusinessId(b.id);
    await this.post(`/stores/${encodeURIComponent(safeId)}/products`, p);
  }
}

export function restCommerceFromEnv(
  env: Record<string, string | undefined> = readEnvMap(),
): RestCommerceAdapter {
  return new RestCommerceAdapter({
    baseUrl: env.COMMERCE_API_BASE_URL,
    apiKey: env.COMMERCE_API_KEY,
  });
}
