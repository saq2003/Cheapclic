import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseModel } from "../src/cost-optimizer.ts";
import { makeNode, addChild, rollup, delegate } from "../src/team-of-teams.ts";
import { rankIdeas, makePlan } from "../src/income-ideas.ts";
import { newBusiness, transition, addProduct, placeOrder, businessReport } from "../src/auto-business.ts";
import { SecurityGuard } from "../src/security-guard.ts";
import { judge } from "../src/multi-model-debate.ts";

const models = [
  { id: "cheap", inputCostPer1M: 0.1, outputCostPer1M: 0.2, quality: 0.7, contextTokens: 100000 },
  { id: "mid", inputCostPer1M: 1, outputCostPer1M: 2, quality: 0.85, contextTokens: 100000 },
  { id: "top", inputCostPer1M: 10, outputCostPer1M: 20, quality: 0.95, contextTokens: 100000 },
];
test("cost optimizer picks cheapest meeting quality floor", () => {
  const c = chooseModel(models, { estimatedInputTokens: 10000, estimatedOutputTokens: 2000, minQuality: 0.8 });
  assert.equal(c?.model.id, "mid");
  assert.ok((c?.savingsVsMostExpensive ?? 0) > 0.8);
});
test("cost optimizer never drops quality silently", () => {
  assert.equal(chooseModel(models, { estimatedInputTokens: 1, estimatedOutputTokens: 1, minQuality: 0.99 }), null);
});
test("team of teams rollup + delegation", () => {
  const ceo = makeNode("ceo", "CEO", "chief", 100);
  const eng = addChild(ceo, makeNode("eng", "Eng Team", "engineering", 500));
  addChild(eng, makeNode("dev1", "Dev", "engineering", 200));
  addChild(ceo, makeNode("mkt", "Marketing", "marketing", 300));
  assert.equal(rollup(ceo).budgetUsd, 1100);
  assert.equal(delegate(ceo, { skill: "engineering", estimatedCostUsd: 50 })?.id, "eng");
  assert.equal(delegate(ceo, { skill: "legal", estimatedCostUsd: 1 }), null);
});
test("income ideas ranked by evidence-backed score", () => {
  const ranked = rankIdeas([
    { id: "a", title: "Weak", demand: 0.2, competition: 0.9, marginPotential: 0.3, speedToRevenue: 0.4, startupCostUsd: 100, evidence: ["x"] },
    { id: "b", title: "Strong", demand: 0.9, competition: 0.2, marginPotential: 0.8, speedToRevenue: 0.8, startupCostUsd: 200, evidence: ["x", "y"] },
  ]);
  assert.equal(ranked[0].id, "b");
  assert.ok(makePlan(ranked[0]).steps.length >= 4);
});
test("auto business workflow + report", () => {
  const b = newBusiness("b1", "Test Store");
  transition(b, "store_built");
  addProduct(b, { id: "p1", name: "Widget", priceUsd: 20, costUsd: 8, stock: 10 });
  transition(b, "products_listed"); transition(b, "selling");
  const o = placeOrder(b, "o1", "p1", 2); o.status = "paid";
  const r = businessReport(b);
  assert.equal(r.revenueUsd, 40); assert.equal(r.profitUsd, 24);
  assert.throws(() => transition(b, "idea"));
});
test("security guard + debate judge", () => {
  const g = new SecurityGuard(10);
  assert.equal(g.check({ agentId: "a", kind: "spend", description: "x", amountUsd: 50 }).needsApproval, true);
  assert.equal(g.check({ agentId: "a", kind: "read", description: "x" }).allowed, true);
  assert.equal(judge([
    { modelId: "m1", answer: "Yes", confidence: 0.6 },
    { modelId: "m2", answer: "yes", confidence: 0.5 },
    { modelId: "m3", answer: "No", confidence: 0.9 },
  ])?.answer.toLowerCase(), "yes");
});
