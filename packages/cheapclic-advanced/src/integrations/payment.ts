/**
 * Payment integration: UPI deep links + Razorpay/Stripe adapters.
 * NO real charges here without user's own keys; mock mode by default.
 * Webhook verification uses HMAC-SHA256 (WebCrypto, works Node+browser),
 * fails closed on missing/empty secrets, and supports replay deduplication.
 */
import type { KvStore } from "./persistence.ts";
import { assertSafeRedirectUrl, readBodyLimited, readEnvMap } from "./url-safety.ts";

export const UPI_ID_PATTERN = /^[\w.\-]{2,}@[a-zA-Z][a-zA-Z0-9.\-]*$/;

/** Convert a positive major-unit decimal amount to integer minor units safely. */
export function toMinorUnits(amount: number, decimals = 2): number {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw new Error("amount must be finite and > 0");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
    throw new Error("decimals must be integer 0..4");
  }
  // Use string decimal scaling so values like 1.005 round half-up to 101 instead of 100.
  const fixed = amount.toFixed(decimals + 4);
  const [whole, frac = ""] = fixed.split(".");
  const scale = 10 ** decimals;
  const keep = frac.slice(0, decimals).padEnd(decimals, "0");
  const nextDigit = Number(frac[decimals] ?? "0");
  let minor = Number(whole) * scale + Number(keep);
  if (nextDigit >= 5) minor += 1;
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error("amount is below minimum 1 minor unit");
  }
  return minor;
}

export function upiPaymentLink(o: {
  upiId: string;
  payeeName: string;
  amountInr: number;
  note?: string;
  txnRef?: string;
}): string {
  if (typeof o.upiId !== "string" || !UPI_ID_PATTERN.test(o.upiId.trim())) {
    throw new Error("invalid UPI id");
  }
  const paise = toMinorUnits(o.amountInr, 2);
  if (typeof o.payeeName !== "string" || !o.payeeName.trim()) {
    throw new Error("payeeName required");
  }
  const q = new URLSearchParams({
    pa: o.upiId.trim(),
    pn: o.payeeName.trim(),
    am: (paise / 100).toFixed(2),
    cu: "INR",
    tn: o.note ?? "Cheapclic payment",
  });
  if (o.txnRef) q.set("tr", o.txnRef);
  return `upi://pay?${q.toString()}`;
}

/** QR payload = same UPI string; render with any QR lib in UI. */
export const upiQrPayload = upiPaymentLink;

function encodeBase64Utf8(value: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(value, "utf8").toString("base64");
  }
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function toBytes(data: string | Uint8Array): Uint8Array {
  if (typeof data === "string") return new TextEncoder().encode(data);
  return data;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function hmacBytes(secret: string, data: string | Uint8Array): Promise<Uint8Array> {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("webhook secret must be a non-empty string");
  }
  const keyBytes = new TextEncoder().encode(secret);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = toBytes(data);
  const sig = await crypto.subtle.sign("HMAC", key, payload as BufferSource);
  return new Uint8Array(sig);
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export async function verifyRazorpayWebhook(
  body: string | Uint8Array,
  signature: string,
  secret: string,
): Promise<boolean> {
  if (typeof secret !== "string" || secret.length === 0) return false;
  if (typeof body !== "string" && !(body instanceof Uint8Array)) return false;
  const provided = hexToBytes(typeof signature === "string" ? signature.trim() : "");
  if (!provided) return false;
  const expected = await hmacBytes(secret, body);
  return timingSafeEqualBytes(expected, provided);
}

export async function verifyStripeWebhook(
  body: string | Uint8Array,
  header: string,
  secret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
  maxFutureSkewSec = 60,
): Promise<boolean> {
  if (typeof secret !== "string" || secret.length === 0) return false;
  if (typeof header !== "string" || header.trim().length === 0) return false;
  if (typeof body !== "string" && !(body instanceof Uint8Array)) return false;
  if (!Number.isFinite(toleranceSec) || toleranceSec < 0) return false;
  if (!Number.isFinite(nowSec) || !Number.isFinite(maxFutureSkewSec) || maxFutureSkewSec < 0) {
    return false;
  }

  const parts = new Map<string, string[]>();
  for (const rawSegment of header.split(",")) {
    const seg = rawSegment.trim();
    const idx = seg.indexOf("=");
    if (idx < 1) continue;
    const key = seg.slice(0, idx).trim();
    const val = seg.slice(idx + 1).trim();
    if (!key || !val) continue;
    const bucket = parts.get(key) ?? [];
    bucket.push(val);
    parts.set(key, bucket);
  }
  const timestamps = parts.get("t");
  const signatures = parts.get("v1");
  if (!timestamps || timestamps.length !== 1 || !signatures || signatures.length === 0) {
    return false;
  }
  const tStr = timestamps[0]!;
  if (!/^\d+$/.test(tStr)) return false;
  const ts = Number(tStr);
  if (!Number.isFinite(ts)) return false;
  if (nowSec - ts > toleranceSec || ts - nowSec > maxFutureSkewSec) {
    return false;
  }

  const prefixBytes = new TextEncoder().encode(`${tStr}.`);
  const bodyBytes = toBytes(body);
  const signed = new Uint8Array(prefixBytes.length + bodyBytes.length);
  signed.set(prefixBytes, 0);
  signed.set(bodyBytes, prefixBytes.length);

  const expected = await hmacBytes(secret, signed);
  return signatures.some((sig) => {
    const provided = hexToBytes(sig);
    return provided !== null && timingSafeEqualBytes(expected, provided);
  });
}

/** Persistent KV-backed replay/idempotency guard for verified webhook event IDs. */
export function createWebhookReplayGuard(kv: KvStore, ttlSec = 86_400) {
  if (!Number.isFinite(ttlSec) || ttlSec <= 0) throw new Error("ttlSec must be finite and > 0");
  return {
    async claimEvent(eventId: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
      if (typeof eventId !== "string" || !eventId.trim()) return false;
      const key = `webhook-seen:${eventId.trim()}`;
      const existing = await kv.get<{ expiresAt: number }>(key);
      if (existing && typeof existing.expiresAt === "number" && existing.expiresAt > nowSec) {
        return false;
      }
      await kv.set(key, { expiresAt: nowSec + ttlSec });
      return true;
    },
  };
}

export interface CheckoutSession {
  id: string;
  url: string;
  mock: boolean;
  provider: string;
  checkoutConfig?: { keyId: string; orderId: string; amountPaise: number; currency: string };
}

export class RazorpayAdapter {
  readonly #keyId?: string;
  readonly #keySecret?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    cfg: { keyId?: string; keySecret?: string; timeoutMs?: number } = {},
    fetchFn: typeof fetch = fetch,
  ) {
    this.#keyId = cfg.keyId?.trim() || undefined;
    this.#keySecret = cfg.keySecret?.trim() || undefined;
    this.timeoutMs = cfg.timeoutMs ?? 20_000;
    this.fetchFn = fetchFn;
  }

  async createOrder(amountInr: number, receipt: string): Promise<CheckoutSession> {
    const amountPaise = toMinorUnits(amountInr, 2);
    if (typeof receipt !== "string" || !receipt.trim()) throw new Error("receipt required");
    if (!this.#keyId || !this.#keySecret) {
      return {
        id: `mock_order_${receipt.trim()}`,
        url: "mock://razorpay/checkout",
        mock: true,
        provider: "razorpay",
      };
    }
    const auth = encodeBase64Utf8(`${this.#keyId}:${this.#keySecret}`);
    const res = await this.fetchFn("https://api.razorpay.com/v1/orders", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        authorization: `Basic ${auth}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ amount: amountPaise, currency: "INR", receipt: receipt.trim() }),
    });
    if (!res.ok) {
      const snippet = await readBodyLimited(res, 200);
      throw new Error(`Razorpay ${res.status}: ${snippet}`);
    }
    const data: unknown = await res.json();
    if (!data || typeof data !== "object" || typeof (data as { id?: unknown }).id !== "string") {
      throw new Error("Razorpay returned invalid order payload");
    }
    const orderId = (data as { id: string }).id;
    return {
      id: orderId,
      url: `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`,
      mock: false,
      provider: "razorpay",
      checkoutConfig: {
        keyId: this.#keyId,
        orderId,
        amountPaise,
        currency: "INR",
      },
    };
  }

  /** Creates a hosted Razorpay Payment Link returning a real customer-openable short_url. */
  async createPaymentLink(
    amountInr: number,
    referenceId: string,
    description: string,
  ): Promise<CheckoutSession> {
    const amountPaise = toMinorUnits(amountInr, 2);
    if (typeof referenceId !== "string" || !referenceId.trim()) throw new Error("referenceId required");
    if (typeof description !== "string" || !description.trim()) throw new Error("description required");
    if (!this.#keyId || !this.#keySecret) {
      return {
        id: `mock_plink_${referenceId.trim()}`,
        url: "mock://razorpay/payment-link",
        mock: true,
        provider: "razorpay",
      };
    }
    const auth = encodeBase64Utf8(`${this.#keyId}:${this.#keySecret}`);
    const res = await this.fetchFn("https://api.razorpay.com/v1/payment_links", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        authorization: `Basic ${auth}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        reference_id: referenceId.trim(),
        description: description.trim(),
      }),
    });
    if (!res.ok) {
      const snippet = await readBodyLimited(res, 200);
      throw new Error(`Razorpay ${res.status}: ${snippet}`);
    }
    const data: unknown = await res.json();
    const rec = data && typeof data === "object" ? (data as { id?: unknown; short_url?: unknown }) : null;
    if (!rec || typeof rec.id !== "string" || typeof rec.short_url !== "string") {
      throw new Error("Razorpay returned invalid payment link payload");
    }
    return {
      id: rec.id,
      url: assertSafeRedirectUrl(rec.short_url, "Razorpay short_url").href,
      mock: false,
      provider: "razorpay",
    };
  }
}

export class StripeAdapter {
  readonly #secretKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(cfg: { secretKey?: string; timeoutMs?: number } = {}, fetchFn: typeof fetch = fetch) {
    this.#secretKey = cfg.secretKey?.trim() || undefined;
    this.timeoutMs = cfg.timeoutMs ?? 20_000;
    this.fetchFn = fetchFn;
  }

  async createCheckout(
    amountUsd: number,
    productName: string,
    successUrl: string,
    cancelUrl: string,
    opts: { idempotencyKey?: string; currency?: string } = {},
  ): Promise<CheckoutSession> {
    const currency = (opts.currency ?? "usd").toLowerCase();
    const zeroDecimal = new Set(["jpy", "krw", "vnd"]);
    const unitAmount = toMinorUnits(amountUsd, zeroDecimal.has(currency) ? 0 : 2);
    if (typeof productName !== "string" || !productName.trim()) {
      throw new Error("productName required");
    }
    const safeSuccess = assertSafeRedirectUrl(successUrl, "successUrl").href;
    const safeCancel = assertSafeRedirectUrl(cancelUrl, "cancelUrl").href;
    if (!this.#secretKey) {
      return { id: "mock_cs", url: "mock://stripe/checkout", mock: true, provider: "stripe" };
    }
    const body = new URLSearchParams({
      mode: "payment",
      success_url: safeSuccess,
      cancel_url: safeCancel,
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": currency,
      "line_items[0][price_data][unit_amount]": String(unitAmount),
      "line_items[0][price_data][product_data][name]": productName.trim(),
    });
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
    };
    if (opts.idempotencyKey?.trim()) {
      headers["Idempotency-Key"] = opts.idempotencyKey.trim();
    }
    const res = await this.fetchFn("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers,
      body,
    });
    if (!res.ok) {
      const snippet = await readBodyLimited(res, 200);
      throw new Error(`Stripe ${res.status}: ${snippet}`);
    }
    const data: unknown = await res.json();
    const rec = data && typeof data === "object" ? (data as { id?: unknown; url?: unknown }) : null;
    if (!rec || typeof rec.id !== "string" || typeof rec.url !== "string") {
      throw new Error("Stripe returned invalid checkout session payload");
    }
    return {
      id: rec.id,
      url: assertSafeRedirectUrl(rec.url, "Stripe checkout URL").href,
      mock: false,
      provider: "stripe",
    };
  }
}

export function paymentsFromEnv(env: Record<string, string | undefined> = readEnvMap()) {
  const razorpayWebhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim() || undefined;
  const stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || undefined;
  return {
    razorpay: new RazorpayAdapter({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
    }),
    stripe: new StripeAdapter({ secretKey: env.STRIPE_SECRET_KEY }),
    upiId: env.UPI_ID?.trim() || undefined,
    upiPayeeName: env.UPI_PAYEE_NAME?.trim() || "Cheapclic",
    verifyRazorpayWebhook: (body: string | Uint8Array, signature: string) =>
      razorpayWebhookSecret
        ? verifyRazorpayWebhook(body, signature, razorpayWebhookSecret)
        : Promise.resolve(false),
    verifyStripeWebhook: (body: string | Uint8Array, header: string, toleranceSec?: number) =>
      stripeWebhookSecret
        ? verifyStripeWebhook(body, header, stripeWebhookSecret, toleranceSec)
        : Promise.resolve(false),
  };
}
