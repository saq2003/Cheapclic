import { test } from "node:test"; import assert from "node:assert/strict";
import { chooseModel } from "../src/cost-optimizer.ts";
import { newBusiness, addProduct, transition, placeOrder, businessReport } from "../src/auto-business.ts";
import { makeNode, addChild, delegate } from "../src/team-of-teams.ts";
import { scoreIdea } from "../src/income-ideas.ts";
import { SecurityGuard } from "../src/security-guard.ts";
import { judge, debate } from "../src/multi-model-debate.ts";
import { AgentMemory } from "../src/memory.ts";
import { upiPaymentLink, verifyStripeWebhook, RazorpayAdapter, StripeAdapter } from "../src/integrations/payment.ts";
import { renderStorefrontHtml, StaticStoreAdapter } from "../src/integrations/store.ts";
import { MemoryKv, JsonFileKv } from "../src/integrations/persistence.ts";

test("audit: NaN/invalid inputs rejected everywhere", async () => {
  assert.throws(()=>chooseModel([{id:"m",inputCostPer1M:1,outputCostPer1M:1,quality:0.9,contextTokens:1e6}],{estimatedInputTokens:NaN,estimatedOutputTokens:1,minQuality:0.5}));
  assert.throws(()=>scoreIdea({id:"i",title:"t",demand:NaN,competition:0,marginPotential:0, speedToRevenue:0,startupCostUsd:0,evidence:[]}));
  assert.equal(new SecurityGuard(10).check({agentId:"a",kind:"spend",description:"x",amountUsd:NaN}).allowed,false);
  assert.equal(new SecurityGuard(10).check({agentId:"a",kind:"computer",description:"x"}).needsApproval,true);
  assert.throws(()=>upiPaymentLink({upiId:"demo@okbank@evil",payeeName:"x",amountInr:1}));
  assert.throws(()=>upiPaymentLink({upiId:"demo@okbank",payeeName:"x",amountInr:NaN}));
  await assert.rejects(()=>new RazorpayAdapter().createOrder(-5,"r"));
  await assert.rejects(()=>new StripeAdapter().createCheckout(10,"x","javascript:alert(1)","https://x/no"));
});
test("audit: business duplicates, fractional qty, deleted product report", () => {
  const b=newBusiness("b","S"); transition(b,"store_built");
  addProduct(b,{id:"p",name:"W",priceUsd:20,costUsd:5,stock:5});
  assert.throws(()=>addProduct(b,{id:"p",name:"W2",priceUsd:20,costUsd:5,stock:5}));
  assert.throws(()=>addProduct(b,{id:"q",name:"W",priceUsd:20,costUsd:5,stock:-1}));
  transition(b,"products_listed"); transition(b,"selling");
  assert.throws(()=>placeOrder(b,"o1","p",1.5));
  const o=placeOrder(b,"o1","p",2); o.status="paid";
  assert.throws(()=>placeOrder(b,"o1","p",1));
  b.products=[]; assert.equal(businessReport(b).revenueUsd,40); // no crash
});
test("audit: team cycle + delegate validation", () => {
  const ceo=makeNode("ceo","CEO","chief",100); const eng=addChild(ceo,makeNode("eng","E","engineering",100));
  assert.throws(()=>addChild(eng,ceo));
  assert.throws(()=>delegate(ceo,{skill:"",estimatedCostUsd:1}));
  assert.throws(()=>delegate(ceo,{skill:"engineering",estimatedCostUsd:NaN}));
});
test("audit: debate partial failure + confidence validation + memory empty query", async () => {
  assert.throws(()=>judge([{modelId:"m",answer:"y",confidence:2}]));
  const r=await debate(["a","b"],"p",async(m)=>{if(m==="a")throw new Error("down");return{modelId:m,answer:"ok",confidence:0.9}});
  assert.equal(r?.answer,"ok");
  const mem=new AgentMemory(); mem.remember("k","v"); assert.deepEqual(mem.recall("  "),[]);
});
test("audit: stripe webhook replay + multiple signatures", async () => {
  const enc=new TextEncoder(); const key=await crypto.subtle.importKey("raw",enc.encode("s"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const t=Math.floor(Date.now()/1000);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(`${t}.body`)))].map(x=>x.toString(16).padStart(2,"0")).join("");
  assert.equal(await verifyStripeWebhook("body",`t=${t},v1=bad,v1=${sig}`,"s"),true);
  assert.equal(await verifyStripeWebhook("body",`t=${t-10000},v1=${sig}`,"s"),false);
});
test("audit: storefront currency XSS + path traversal + persistence safety", async () => {
  const b=newBusiness("../evil","S"); addProduct(b,{id:"p",name:"W",priceUsd:10,costUsd:1,stock:1});
  const html=renderStorefrontHtml(b,{currency:"<script>alert(1)</script>"});
  assert.doesNotMatch(html,/<script>alert/);
  await assert.rejects(()=>new StaticStoreAdapter(async()=>{}).buildStore(b));
  await assert.rejects(()=>new MemoryKv().set("k",undefined));
  const j=new JsonFileKv("x.json",{read:async()=>"not-json{",write:async()=>{}});
  await assert.rejects(()=>j.get("k"));
});
