import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseModel, escalationLadder, nextEscalationStep, computeActualCostUsd } from "../src/cost-optimizer.ts";
import { makeNode, addChild, rollup, delegate, recordSpend, report } from "../src/team-of-teams.ts";
import { rankIdeas, makePlan, scoreIdea, handoffToAutoBusiness } from "../src/income-ideas.ts";
import {
  newBusiness,
  transition,
  addProduct,
  placeOrder,
  markOrderPaid,
  fulfillOrder,
  cancelOrder,
  refundOrder,
  businessReport,
} from "../src/auto-business.ts";
import { SecurityGuard } from "../src/security-guard.ts";
import { judge } from "../src/multi-model-debate.ts";

const models = [
  { id: "cheap", inputCostPer1M: 0.1, outputCostPer1M: 0.2, quality: 0.7, contextTokens: 100000, maxOutputTokens: 4096 },
  { id: "mid", inputCostPer1M: 1, outputCostPer1M: 2, quality: 0.85, contextTokens: 100000, maxOutputTokens: 8192 },
  { id: "top", inputCostPer1M: 10, outputCostPer1M: 20, quality: 0.95, contextTokens: 100000, maxOutputTokens: 16384 },
];

test("cost optimizer picks cheapest meeting quality floor with exact savings", () => {
  const c = chooseModel(models, { estimatedInputTokens: 10000, estimatedOutputTokens: 2000, minQuality: 0.8 });
  assert.equal(c?.model.id, "mid");
  assert.equal(c?.estimatedCostUsd, 0.014);
  assert.equal(c?.savingsVsMostExpensive, 0.9);
});

test("cost optimizer never drops quality silently and builds Pareto ladder", () => {
  assert.equal(chooseModel(models, { estimatedInputTokens: 1, estimatedOutputTokens: 1, minQuality: 0.99 }), null);
  const noisy = [
    { id: "m1", inputCostPer1M: 0.1, outputCostPer1M: 0.1, quality: 0.85, contextTokens: 10000 },
    { id: "m2-worse", inputCostPer1M: 0.5, outputCostPer1M: 0.5, quality: 0.80, contextTokens: 10000 },
    { id: "m3-best", inputCostPer1M: 2.0, outputCostPer1M: 2.0, quality: 0.95, contextTokens: 10000 },
  ];
  const ladder = escalationLadder(noisy, { estimatedInputTokens: 1000, estimatedOutputTokens: 1000, minQuality: 0.7 });
  assert.deepEqual(ladder.map((m) => m.id), ["m1", "m3-best"]);
  assert.equal(nextEscalationStep(noisy, { estimatedInputTokens: 1000, estimatedOutputTokens: 1000, minQuality: 0.7 }, "m1")?.id, "m3-best");
  assert.equal(
    computeActualCostUsd(
      { id: "cached", inputCostPer1M: 1, cachedInputCostPer1M: 0.25, outputCostPer1M: 4, quality: 0.9, contextTokens: 10000 },
      { inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 500_000 },
    ),
    3.25,
  );
});

test("team of teams rollup, delegation, spend recording, and O(N) report", () => {
  const ceo = makeNode("ceo", "CEO", "chief", 100);
  const eng = addChild(ceo, makeNode("eng", "Eng Team", "engineering", 500));
  addChild(eng, makeNode("dev1", "Dev", "engineering", 200));
  addChild(ceo, makeNode("mkt", "Marketing", "marketing", 300));
  assert.equal(rollup(ceo).budgetUsd, 1100);
  assert.equal(delegate(ceo, { skill: "engineering", estimatedCostUsd: 50 })?.id, "eng");
  assert.equal(delegate(ceo, { skill: "art", estimatedCostUsd: 1 }), null); // must not substring-match marketing
  assert.equal(delegate(ceo, { skill: "legal", estimatedCostUsd: 1 }), null);
  recordSpend(eng, 100);
  const rep = report(ceo);
  assert.equal(rep.agents, 4);
  assert.equal(rep.spentUsd, 100);
  assert.equal(rep.overspent, false);
});

test("income ideas normalized weights, evidence-first ranking, and handoff", () => {
  const ranked = rankIdeas([
    { id: "no-ev", title: "Unproven", demand: 1, competition: 0, marginPotential: 1, speedToRevenue: 1, startupCostUsd: 0, evidence: [] },
    { id: "a", title: "Weak", demand: 0.2, competition: 0.9, marginPotential: 0.3, speedToRevenue: 0.4, startupCostUsd: 100, evidence: ["x"] },
    { id: "b", title: "Strong", demand: 0.9, competition: 0.2, marginPotential: 0.8, speedToRevenue: 0.8, startupCostUsd: 200, evidence: ["x", "y"] },
  ]);
  assert.equal(ranked[0]!.id, "b");
  assert.equal(ranked[ranked.length - 1]!.id, "no-ev");
  const plan = makePlan(ranked[0]!);
  assert.equal(plan.ideaId, "b");
  assert.equal(plan.steps.length, 5);
  const biz = handoffToAutoBusiness(ranked[0]!, "biz-b");
  assert.equal(biz.id, "biz-b");
  assert.equal(biz.stage, "idea");

  const customScored = scoreIdea(
    { id: "c", title: "Custom", demand: 0.8, competition: 0.2, marginPotential: 0.8, speedToRevenue: 0.8, startupCostUsd: 10, evidence: ["https://example.com"] },
    { demand: 2, margin: 2, speed: 2, lowCompetition: 2 },
  );
  assert.equal(customScored.score, 0.8);
  assert.equal(customScored.verdict, "strong — build a plan");
});

test("auto business workflow, order lifecycle, and report", () => {
  const b = newBusiness("b1", "Test Store");
  transition(b, "store_built");
  const p = addProduct(b, { id: "p1", name: "Widget", priceUsd: 20, costUsd: 8, stock: 10 });
  transition(b, "products_listed");
  transition(b, "selling");
  const o = placeOrder(b, "o1", "p1", 2);
  assert.equal(o.totalUsd, 40);
  assert.equal(b.products[0]!.stock, 8);
  markOrderPaid(b, "o1");
  fulfillOrder(b, "o1");
  const r = businessReport(b);
  assert.equal(r.orders, 1);
  assert.equal(r.unitsSold, 2);
  assert.equal(r.revenueUsd, 40);
  assert.equal(r.profitUsd, 24);
  refundOrder(b, "o1");
  assert.equal(b.products[0]!.stock, 10);
  assert.equal(businessReport(b).orders, 0);
  const o2 = placeOrder(b, "o2", p.id, 3);
  assert.equal(b.products[0]!.stock, 7);
  cancelOrder(b, o2.id);
  assert.equal(b.products[0]!.stock, 10);
  assert.throws(() => transition(b, "idea"), /invalid transition/);
});

test("security guard + debate judge", () => {
  const g = new SecurityGuard(10);
  assert.equal(g.check({ agentId: "a", kind: "spend", description: "x", amountUsd: 50 }).needsApproval, true);
  assert.equal(g.check({ agentId: "a", kind: "read", description: "x" }).allowed, true);
  assert.equal(
    judge([
      { modelId: "m1", answer: "Yes", confidence: 0.6 },
      { modelId: "m2", answer: "yes.", confidence: 0.5 },
      { modelId: "m3", answer: "No", confidence: 0.9 },
    ])?.answer.toLowerCase(),
    "yes",
  );
});
