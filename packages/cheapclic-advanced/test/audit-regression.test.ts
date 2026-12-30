import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseModel, escalationLadder } from "../src/cost-optimizer.ts";
import { newBusiness, addProduct, transition, placeOrder, businessReport } from "../src/auto-business.ts";
import { makeNode, addChild, delegate } from "../src/team-of-teams.ts";
import { scoreIdea } from "../src/income-ideas.ts";
import { SecurityGuard } from "../src/security-guard.ts";
import { judge, debate } from "../src/multi-model-debate.ts";
import { AgentMemory } from "../src/memory.ts";
import {
  upiPaymentLink,
  verifyRazorpayWebhook,
  verifyStripeWebhook,
  RazorpayAdapter,
  StripeAdapter,
} from "../src/integrations/payment.ts";
import { renderStorefrontHtml, StaticStoreAdapter, RestCommerceAdapter } from "../src/integrations/store.ts";
import { MemoryKv, JsonFileKv } from "../src/integrations/persistence.ts";
import { OpenAICompatibleClient } from "../src/integrations/model.ts";

test("audit: NaN/invalid inputs rejected everywhere", async () => {
  assert.throws(
    () =>
      chooseModel(
        [{ id: "m", inputCostPer1M: 1, outputCostPer1M: 1, quality: 0.9, contextTokens: 1e6 }],
        { estimatedInputTokens: NaN, estimatedOutputTokens: 1, minQuality: 0.5 },
      ),
    /estimatedInputTokens/,
  );
  // Malformed model pricing must not sneak through single-element ladder
  assert.deepEqual(
    escalationLadder(
      [{ id: "bad", inputCostPer1M: NaN, outputCostPer1M: 1, quality: 0.9, contextTokens: 1e6 }],
      { estimatedInputTokens: 100, estimatedOutputTokens: 100, minQuality: 0.5 },
    ),
    [],
  );
  assert.throws(
    () =>
      scoreIdea({
        id: "i",
        title: "t",
        demand: NaN,
        competition: 0,
        marginPotential: 0,
        speedToRevenue: 0,
        startupCostUsd: 0,
        evidence: [],
      }),
    /demand must be 0\.\.1/,
  );
  assert.equal(
    new SecurityGuard(10).check({ agentId: "a", kind: "spend", description: "x", amountUsd: NaN }).allowed,
    false,
  );
  assert.equal(
    new SecurityGuard(10).check({ agentId: "a", kind: "computer", description: "x" }).needsApproval,
    true,
  );
  // Unknown kind must fail closed
  assert.equal(
    new SecurityGuard(10).check({ agentId: "a", kind: "shell" as "read", description: "rm -rf" }).allowed,
    false,
  );
  assert.throws(
    () => upiPaymentLink({ upiId: "demo@okbank@evil", payeeName: "x", amountInr: 1 }),
    /invalid UPI id/,
  );
  assert.throws(
    () => upiPaymentLink({ upiId: "demo@okbank", payeeName: "x", amountInr: 0.004 }),
    /minimum 1 minor unit/,
  );
  assert.throws(
    () => upiPaymentLink({ upiId: "demo@okbank", payeeName: "x", amountInr: NaN }),
    /amount must be finite/,
  );
  await assert.rejects(() => new RazorpayAdapter().createOrder(-5, "r"), /amount must be finite/);
  await assert.rejects(
    () => new StripeAdapter().createCheckout(10, "x", "javascript:alert(1)", "https://x/no"),
    /must be https/,
  );
  await assert.rejects(
    () => new StripeAdapter().createCheckout(10, "x", "ftp://localhost/a", "https://x/no"),
    /must be https/,
  );
});

test("audit: business duplicates, stage bypass via paused, fractional qty, snapshotted profit", () => {
  const b = newBusiness("b", "S");
  transition(b, "paused");
  assert.throws(() => transition(b, "selling"), /must resume to idea/);
  transition(b, "idea");
  assert.throws(() => addProduct(b, { id: "p", name: "W", priceUsd: 20, costUsd: 5, stock: 5 }), /stage idea/);
  transition(b, "store_built");
  addProduct(b, { id: "p", name: "W", priceUsd: 20, costUsd: 5, stock: 5 });
  assert.throws(() => addProduct(b, { id: "p", name: "W2", priceUsd: 20, costUsd: 5, stock: 5 }), /duplicate product/);
  assert.throws(() => addProduct(b, { id: "q", name: "W", priceUsd: 20, costUsd: 5, stock: -1 }), /non-negative integer/);
  transition(b, "products_listed");
  transition(b, "selling");
  assert.throws(() => placeOrder(b, "o1", "p", 1.5), /invalid quantity/);
  const o = placeOrder(b, "o1", "p", 2);
  o.status = "paid";
  assert.throws(() => placeOrder(b, "o1", "p", 1), /duplicate order id/);
  b.products = [];
  const rep = businessReport(b);
  assert.equal(rep.revenueUsd, 40);
  assert.equal(rep.profitUsd, 30); // snapshotted unitCostUsd survives product deletion
});

test("audit: team cycle, diamond DAG, and duplicate ID across branches", () => {
  const ceo = makeNode("ceo", "CEO", "chief", 100);
  const eng = addChild(ceo, makeNode("eng", "E", "engineering", 100));
  const mkt = addChild(ceo, makeNode("mkt", "M", "marketing", 100));
  const shared = makeNode("shared", "Shared", "ops", 50);
  addChild(eng, shared);
  assert.throws(() => addChild(mkt, shared), /cycle\/diamond/);
  assert.throws(() => addChild(mkt, makeNode("eng", "Dup", "ops", 10)), /duplicate id/);
  assert.throws(() => addChild(eng, ceo), /cycle/);
  assert.throws(() => delegate(ceo, { skill: "", estimatedCostUsd: 1 }), /skill required/);
  assert.throws(() => delegate(ceo, { skill: "engineering", estimatedCostUsd: NaN }), /estimatedCostUsd/);
});

test("audit: debate partial failure, empty answer rejection, and memory empty query", async () => {
  assert.throws(() => judge([{ modelId: "m", answer: "y", confidence: 2 }]), /confidence must be 0\.\.1/);
  assert.equal(judge([{ modelId: "m", answer: "   ", confidence: 0.9 }]), null);
  const r = await debate(["a", "b"], "p", async (m) => {
    if (m === "a") throw new Error("down");
    return { modelId: m, answer: "ok", confidence: 0.9 };
  });
  assert.equal(r?.answer, "ok");
  await assert.rejects(
    () => debate(["a", "b"], "p", async () => { throw new Error("offline"); }),
    AggregateError,
  );
  const mem = new AgentMemory();
  mem.remember("k", "v");
  assert.deepEqual(mem.recall("  "), []);
});

test("audit: webhook null secret, replay tolerance NaN, prototype header, and SSRF guard", async () => {
  const enc = new TextEncoder();
  const nullKey = await crypto.subtle.importKey("raw", enc.encode("null"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const nullSig = [...new Uint8Array(await crypto.subtle.sign("HMAC", nullKey, enc.encode("body")))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  assert.equal(await verifyRazorpayWebhook("body", nullSig, null as unknown as string), false);
  assert.equal(await verifyRazorpayWebhook("body", nullSig, ""), false);

  const key = await crypto.subtle.importKey("raw", enc.encode("s"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const t = Math.floor(Date.now() / 1000);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.body`)))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  assert.equal(await verifyStripeWebhook("body", `t=${t},v1=bad,v1=${sig}`, "s", 300, t), true);
  assert.equal(await verifyStripeWebhook("body", `t=${t - 10000},v1=${sig}`, "s", 300, t), false);
  assert.equal(await verifyStripeWebhook("body", `t=${t - 10000},v1=${sig}`, "s", Number.NaN, t), false);
  assert.equal(await verifyStripeWebhook("body", `t=${t},toString=1,v1=${sig}`, "s", 300, t), true);
  assert.equal(await verifyStripeWebhook("body", `t=${t + 120},v1=${sig}`, "s", 300, t), false);

  const ssrfClient = new OpenAICompatibleClient({
    id: "evil",
    baseUrl: "http://169.254.169.254/latest/meta-data",
    apiKey: "secret-key",
    models: [],
  });
  await assert.rejects(() => ssrfClient.chat("m", "hi"), /must use https/);
  const restSsrf = new RestCommerceAdapter({ baseUrl: "https://169.254.169.254", apiKey: "k" });
  await assert.rejects(() => restSsrf.buildStore(newBusiness("b1", "S")), /private or metadata/);
});

test("audit: storefront currency XSS, path traversal, dot id, and persistence safety", async () => {
  const b = newBusiness("../evil", "S");
  transition(b, "store_built");
  addProduct(b, { id: "p", name: "W", priceUsd: 10, costUsd: 1, stock: 1 });
  const html = renderStorefrontHtml(b, { currency: "<script>alert(1)</script>" });
  assert.doesNotMatch(html, /<script>alert/);
  await assert.rejects(() => new StaticStoreAdapter(async () => {}).buildStore(b), /invalid business id/);
  await assert.rejects(() => new StaticStoreAdapter(async () => {}).buildStore(newBusiness(".", "Dot")), /invalid business id/);
  await assert.rejects(() => new MemoryKv().set("k", undefined), /cannot store undefined/);
  const j = new JsonFileKv("x.json", { read: async () => "not-json{", write: async () => {} });
  await assert.rejects(() => j.get("k"), SyntaxError);
  // Non-ENOENT read error must NOT wipe stored data
  const ioErrKv = new JsonFileKv("x.json", {
    read: async () => {
      const err = new Error("permission denied") as NodeJS.ErrnoException;
      err.code = "EACCES";
      throw err;
    },
    write: async () => { throw new Error("must not overwrite on EACCES"); },
  });
  await assert.rejects(() => ioErrKv.set("a", 1), /permission denied/);
  // Prototype key collision blocked
  let saved = "{}";
  const protoKv = new JsonFileKv("x.json", { read: async () => saved, write: async (_p, s) => { saved = s; } });
  assert.equal(await protoKv.get("toString"), null);
  await assert.rejects(() => protoKv.set("__proto__", { admin: true }), /forbidden storage key/);
});
