/**
 * Auto Business (Feature 3)
 * State machine for an agent-run business:
 * idea -> store built -> products listed -> orders -> report.
 * Side effects (deploying a site, charging payments) are injected
 * adapters; every money-moving step requires explicit approval.
 */
export type BusinessStage = "idea" | "store_built" | "products_listed" | "selling" | "reporting" | "paused";
export interface Product { id: string; name: string; priceUsd: number; costUsd: number; stock: number }
export interface Order { id: string; productId: string; qty: number; totalUsd: number; status: "pending" | "paid" | "fulfilled" | "refunded" }
export interface Business {
  id: string; name: string; stage: BusinessStage;
  products: Product[]; orders: Order[];
}
export function newBusiness(id: string, name: string): Business {
  return { id, name, stage: "idea", products: [], orders: [] };
}
const NEXT: Record<BusinessStage, BusinessStage[]> = {
  idea: ["store_built", "paused"],
  store_built: ["products_listed", "paused"],
  products_listed: ["selling", "paused"],
  selling: ["reporting", "paused"],
  reporting: ["selling", "paused"],
  paused: ["idea", "store_built", "products_listed", "selling"],
};
export function transition(b: Business, to: BusinessStage): Business {
  if (!NEXT[b.stage].includes(to)) throw new Error(`invalid transition ${b.stage} -> ${to}`);
  if (to === "products_listed" && b.products.length === 0) throw new Error("list at least one product first");
  if (to === "selling" && b.products.every(p => p.stock <= 0)) throw new Error("no stock to sell");
  b.stage = to; return b;
}
export function addProduct(b: Business, p: Product): Product {
  if(!p.id||!p.name)throw new Error("product id and name required");
  if(b.products.some(x=>x.id===p.id))throw new Error(`duplicate product ${p.id}`);
  if(!Number.isFinite(p.priceUsd)||!Number.isFinite(p.costUsd)||p.costUsd<0)throw new Error("invalid price/cost");
  if(!Number.isInteger(p.stock)||p.stock<0)throw new Error("stock must be a non-negative integer");
  if (p.priceUsd <= p.costUsd) throw new Error("price must exceed cost (no loss-making listings)");
  b.products.push(p); return p;
}
export function placeOrder(b: Business, orderId: string, productId: string, qty: number): Order {
  if (b.stage !== "selling") throw new Error("business is not selling yet");
  const p = b.products.find(x => x.id === productId);
  if (!p) throw new Error(`unknown product ${productId}`);
  if(!orderId||b.orders.some(o=>o.id===orderId))throw new Error("duplicate or missing order id");
  if (!Number.isInteger(qty)||qty <= 0 || qty > p.stock) throw new Error("invalid quantity / out of stock");
  p.stock -= qty;
  const order: Order = { id: orderId, productId, qty, totalUsd: p.priceUsd * qty, status: "pending" };
  b.orders.push(order); return order;
}
export interface BusinessReport { name: string; stage: BusinessStage; orders: number; revenueUsd: number; profitUsd: number; unitsSold: number }
export function businessReport(b: Business): BusinessReport {
  const paid = b.orders.filter(o => o.status === "paid" || o.status === "fulfilled");
  let revenueUsd = 0, profitUsd = 0, unitsSold = 0;
  for (const o of paid) {
    const p = b.products.find(x => x.id === o.productId); if(!p){revenueUsd+=o.totalUsd;unitsSold+=o.qty;continue;}
    revenueUsd += o.totalUsd; profitUsd += (p.priceUsd - p.costUsd) * o.qty; unitsSold += o.qty;
  }
  return { name: b.name, stage: b.stage, orders: paid.length, revenueUsd, profitUsd, unitsSold };
}
/** Adapter the host implements with a real site builder / commerce API. */
export interface StoreAdapter {
  buildStore(b: Business): Promise<{ url: string }>;
  publishProduct(b: Business, p: Product): Promise<void>;
}
