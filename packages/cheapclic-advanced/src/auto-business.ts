/**
 * Auto Business (Feature 3)
 * State machine for an agent-run business:
 * idea -> store_built -> products_listed -> selling -> reporting.
 * Side effects (deploying a site, charging payments) are injected
 * adapters; every money-moving step can be gated by SecurityGuard.
 */
import type { SecurityGuard } from "./security-guard.ts";

export type BusinessStage =
  | "idea"
  | "store_built"
  | "products_listed"
  | "selling"
  | "reporting"
  | "paused";

export type ActiveBusinessStage = Exclude<BusinessStage, "paused">;
export type OrderStatus = "pending" | "paid" | "fulfilled" | "cancelled" | "refunded";

export interface Product {
  id: string;
  name: string;
  priceUsd: number;
  costUsd: number;
  stock: number;
  /** Optional explicit INR price for UPI billing without FX guesswork. */
  priceInr?: number;
}

export interface Order {
  id: string;
  productId: string;
  qty: number;
  totalUsd: number;
  /** Snapshotted at order time so edits/deletions never corrupt profit reports. */
  unitPriceUsd?: number;
  unitCostUsd?: number;
  status: OrderStatus;
  createdAt?: string;
  updatedAt?: string;
  approvalToken?: string;
}

export interface Business {
  id: string;
  name: string;
  stage: BusinessStage;
  pausedFrom?: ActiveBusinessStage;
  products: Product[];
  orders: Order[];
}

function assertRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a non-null object`);
  }
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function toCents(amountUsd: number): number {
  return Math.round(amountUsd * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

function validateProductFields(p: Product): Product {
  assertRecord(p, "product");
  const id = assertNonEmptyString(p.id, "product id");
  const name = assertNonEmptyString(p.name, "product name");
  if (!Number.isFinite(p.priceUsd) || !Number.isFinite(p.costUsd) || p.costUsd < 0) {
    throw new Error("invalid price/cost");
  }
  if (!Number.isInteger(p.stock) || p.stock < 0) {
    throw new Error("stock must be a non-negative integer");
  }
  if (p.priceUsd <= p.costUsd) {
    throw new Error("price must exceed cost (no loss-making listings)");
  }
  if (p.priceInr !== undefined && (!Number.isFinite(p.priceInr) || p.priceInr <= 0)) {
    throw new Error("priceInr must be finite and > 0");
  }
  const normalized: Product = {
    id,
    name,
    priceUsd: fromCents(toCents(p.priceUsd)),
    costUsd: fromCents(toCents(p.costUsd)),
    stock: p.stock,
  };
  if (p.priceInr !== undefined) {
    normalized.priceInr = fromCents(toCents(p.priceInr));
  }
  return normalized;
}

export function newBusiness(id: string, name: string): Business {
  const cleanId = assertNonEmptyString(id, "business id");
  const cleanName = assertNonEmptyString(name, "business name");
  return { id: cleanId, name: cleanName, stage: "idea", products: [], orders: [] };
}

const NEXT = new Map<BusinessStage, readonly BusinessStage[]>([
  ["idea", ["store_built", "paused"]],
  ["store_built", ["products_listed", "paused"]],
  ["products_listed", ["selling", "paused"]],
  ["selling", ["reporting", "paused"]],
  ["reporting", ["selling", "paused"]],
  ["paused", ["idea", "store_built", "products_listed", "selling", "reporting"]],
]);

export function transition(b: Business, to: BusinessStage): Business {
  assertRecord(b, "business");
  const allowed = NEXT.get(b.stage);
  if (!allowed) {
    throw new Error(`unknown business stage: ${String(b.stage)}`);
  }
  if (!allowed.includes(to)) {
    throw new Error(`invalid transition ${b.stage} -> ${to}`);
  }
  if (b.stage === "paused") {
    if (b.pausedFrom !== undefined && to !== b.pausedFrom) {
      throw new Error(`cannot resume paused business to ${to}; must resume to ${b.pausedFrom}`);
    }
    if (to === "idea" && (b.products.length > 0 || b.orders.length > 0)) {
      throw new Error("cannot regress to idea once products or orders exist");
    }
  }
  if (to === "products_listed" && b.products.length === 0) {
    throw new Error("list at least one product first");
  }
  if (
    to === "selling" &&
    !b.products.some((p) => Number.isInteger(p.stock) && p.stock > 0)
  ) {
    throw new Error("no stock to sell");
  }
  if (to === "paused") {
    b.pausedFrom = b.stage as ActiveBusinessStage;
  } else {
    delete b.pausedFrom;
  }
  b.stage = to;
  return b;
}

export function addProduct(b: Business, p: Product): Product {
  assertRecord(b, "business");
  if (b.stage !== "store_built" && b.stage !== "products_listed" && b.stage !== "selling") {
    throw new Error(`cannot add product while business is in stage ${b.stage}`);
  }
  const normalized = validateProductFields(p);
  if (b.products.some((x) => x.id === normalized.id)) {
    throw new Error(`duplicate product ${normalized.id}`);
  }
  b.products.push(normalized);
  return { ...normalized };
}

export function updateProduct(
  b: Business,
  productId: string,
  patch: Partial<Pick<Product, "name" | "priceUsd" | "costUsd" | "stock" | "priceInr">>,
): Product {
  assertRecord(b, "business");
  const id = assertNonEmptyString(productId, "product id");
  const existing = b.products.find((x) => x.id === id);
  if (!existing) throw new Error(`unknown product ${id}`);
  const merged = validateProductFields({ ...existing, ...patch, id: existing.id });
  Object.assign(existing, merged);
  if (patch.priceInr === undefined && "priceInr" in patch) {
    delete existing.priceInr;
  }
  return { ...existing };
}

export function restockProduct(b: Business, productId: string, delta: number): Product {
  assertRecord(b, "business");
  const id = assertNonEmptyString(productId, "product id");
  if (!Number.isInteger(delta) || delta <= 0) {
    throw new Error("restock delta must be a positive integer");
  }
  const existing = b.products.find((x) => x.id === id);
  if (!existing) throw new Error(`unknown product ${id}`);
  if (!Number.isInteger(existing.stock) || existing.stock < 0) {
    throw new Error("corrupted product stock");
  }
  existing.stock += delta;
  return { ...existing };
}

export function removeProduct(b: Business, productId: string): boolean {
  assertRecord(b, "business");
  const id = assertNonEmptyString(productId, "product id");
  const idx = b.products.findIndex((x) => x.id === id);
  if (idx === -1) return false;
  b.products.splice(idx, 1);
  return true;
}

export function placeOrder(b: Business, orderId: string, productId: string, qty: number): Order {
  assertRecord(b, "business");
  if (b.stage !== "selling") throw new Error("business is not selling yet");
  const cleanOrderId = assertNonEmptyString(orderId, "order id");
  const cleanProductId = assertNonEmptyString(productId, "product id");
  const p = b.products.find((x) => x.id === cleanProductId);
  if (!p) throw new Error(`unknown product ${cleanProductId}`);
  if (b.orders.some((o) => o.id === cleanOrderId)) {
    throw new Error(`duplicate order id ${cleanOrderId}`);
  }
  if (!Number.isFinite(p.priceUsd) || p.priceUsd <= 0 || !Number.isFinite(p.costUsd) || p.costUsd < 0) {
    throw new Error("corrupted product pricing");
  }
  if (!Number.isInteger(p.stock) || !Number.isInteger(qty) || qty <= 0 || p.stock < qty) {
    throw new Error("invalid quantity / out of stock");
  }
  p.stock -= qty;
  const now = new Date().toISOString();
  const unitPriceCents = toCents(p.priceUsd);
  const unitCostCents = toCents(p.costUsd);
  const order: Order = {
    id: cleanOrderId,
    productId: p.id,
    qty,
    unitPriceUsd: fromCents(unitPriceCents),
    unitCostUsd: fromCents(unitCostCents),
    totalUsd: fromCents(unitPriceCents * qty),
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };
  b.orders.push(order);
  return order;
}

const ORDER_NEXT = new Map<OrderStatus, readonly OrderStatus[]>([
  ["pending", ["paid", "cancelled"]],
  ["paid", ["fulfilled", "refunded"]],
  ["fulfilled", ["refunded"]],
  ["cancelled", []],
  ["refunded", []],
]);

function requireOrder(b: Business, orderId: string): Order {
  assertRecord(b, "business");
  const id = assertNonEmptyString(orderId, "order id");
  const order = b.orders.find((o) => o.id === id);
  if (!order) throw new Error(`unknown order ${id}`);
  const allowed = ORDER_NEXT.get(order.status);
  if (!allowed) throw new Error(`unknown order status: ${String(order.status)}`);
  return order;
}

function restoreStockIfPresent(b: Business, order: Order): void {
  const p = b.products.find((x) => x.id === order.productId);
  if (p && Number.isInteger(p.stock) && Number.isInteger(order.qty) && order.qty > 0) {
    p.stock += order.qty;
  }
}

export interface OrderGuardOptions {
  guard?: SecurityGuard;
  agentId?: string;
  approvalToken?: string;
}

function checkMoneyGate(
  actionDescription: string,
  amountUsd: number,
  opts?: OrderGuardOptions,
): void {
  if (!opts?.guard) return;
  const req = {
    agentId: opts.agentId ?? "auto-business",
    kind: "spend" as const,
    description: actionDescription,
    amountUsd,
  };
  if (opts.approvalToken) {
    if (!opts.guard.verifyAndConsumeApproval(opts.approvalToken, req)) {
      throw new Error("invalid or expired approval token for order payment action");
    }
    return;
  }
  const decision = opts.guard.check(req);
  if (!decision.allowed) {
    throw new Error(`security guard blocked order action: ${decision.reason}`);
  }
}

export function markOrderPaid(b: Business, orderId: string, opts?: OrderGuardOptions): Order {
  const order = requireOrder(b, orderId);
  if (!ORDER_NEXT.get(order.status)?.includes("paid")) {
    throw new Error(`invalid order transition ${order.status} -> paid`);
  }
  checkMoneyGate(`mark order ${order.id} paid`, order.totalUsd, opts);
  order.status = "paid";
  order.updatedAt = new Date().toISOString();
  if (opts?.approvalToken) order.approvalToken = opts.approvalToken;
  return { ...order };
}

export function fulfillOrder(b: Business, orderId: string): Order {
  const order = requireOrder(b, orderId);
  if (!ORDER_NEXT.get(order.status)?.includes("fulfilled")) {
    throw new Error(`invalid order transition ${order.status} -> fulfilled`);
  }
  order.status = "fulfilled";
  order.updatedAt = new Date().toISOString();
  return { ...order };
}

export function cancelOrder(b: Business, orderId: string): Order {
  const order = requireOrder(b, orderId);
  if (!ORDER_NEXT.get(order.status)?.includes("cancelled")) {
    throw new Error(`invalid order transition ${order.status} -> cancelled`);
  }
  restoreStockIfPresent(b, order);
  order.status = "cancelled";
  order.updatedAt = new Date().toISOString();
  return { ...order };
}

export function refundOrder(
  b: Business,
  orderId: string,
  opts?: OrderGuardOptions & { restock?: boolean },
): Order {
  const order = requireOrder(b, orderId);
  if (!ORDER_NEXT.get(order.status)?.includes("refunded")) {
    throw new Error(`invalid order transition ${order.status} -> refunded`);
  }
  checkMoneyGate(`refund order ${order.id}`, order.totalUsd, opts);
  if (opts?.restock !== false) {
    restoreStockIfPresent(b, order);
  }
  order.status = "refunded";
  order.updatedAt = new Date().toISOString();
  if (opts?.approvalToken) order.approvalToken = opts.approvalToken;
  return { ...order };
}

export interface BusinessReport {
  name: string;
  stage: BusinessStage;
  orders: number;
  revenueUsd: number;
  profitUsd: number;
  unitsSold: number;
}

export function businessReport(b: Business): BusinessReport {
  assertRecord(b, "business");
  const paid = b.orders.filter((o) => o.status === "paid" || o.status === "fulfilled");
  let revenueCents = 0;
  let profitCents = 0;
  let unitsSold = 0;
  for (const o of paid) {
    if (!Number.isFinite(o.totalUsd) || o.totalUsd < 0 || !Number.isInteger(o.qty) || o.qty < 0) {
      throw new Error(`corrupted order ${String(o.id)}`);
    }
    const orderTotalCents = toCents(o.totalUsd);
    revenueCents += orderTotalCents;
    unitsSold += o.qty;
    if (o.unitCostUsd !== undefined && Number.isFinite(o.unitCostUsd) && o.unitCostUsd >= 0) {
      profitCents += orderTotalCents - toCents(o.unitCostUsd) * o.qty;
      continue;
    }
    const p = b.products.find((x) => x.id === o.productId);
    if (!p) continue;
    profitCents += (toCents(p.priceUsd) - toCents(p.costUsd)) * o.qty;
  }
  return {
    name: b.name,
    stage: b.stage,
    orders: paid.length,
    revenueUsd: fromCents(revenueCents),
    profitUsd: fromCents(profitCents),
    unitsSold,
  };
}

/** Adapter the host implements with a real site builder / commerce API. */
export interface StoreAdapter {
  buildStore(b: Business): Promise<{ url: string }>;
  publishProduct(b: Business, p: Product): Promise<void>;
}

/** Orchestrates building the store and transitioning state atomically on success. */
export async function deployStore(
  b: Business,
  adapter: StoreAdapter,
  opts?: { guard?: SecurityGuard; agentId?: string; approvalToken?: string },
): Promise<{ url: string; business: Business }> {
  assertRecord(b, "business");
  if (b.stage !== "idea") {
    throw new Error(`store can only be deployed from idea stage (current: ${b.stage})`);
  }
  if (opts?.guard) {
    const req = {
      agentId: opts.agentId ?? "auto-business",
      kind: "send_external" as const,
      description: `deploy store for business ${b.id}`,
    };
    const ok = opts.approvalToken
      ? opts.guard.verifyAndConsumeApproval(opts.approvalToken, req)
      : opts.guard.check(req).allowed;
    if (!ok) throw new Error("security guard blocked store deployment");
  }
  const result = await adapter.buildStore(b);
  transition(b, "store_built");
  return { url: result.url, business: b };
}
