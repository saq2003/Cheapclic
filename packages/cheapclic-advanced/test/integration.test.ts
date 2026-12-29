import { test } from "node:test"; import assert from "node:assert/strict";
import { OpenAICompatibleClient, providerFromEnv } from "../src/integrations/model.ts";
import { renderStorefrontHtml, StaticStoreAdapter, RestCommerceAdapter } from "../src/integrations/store.ts";
import { upiPaymentLink, RazorpayAdapter, StripeAdapter, verifyRazorpayWebhook } from "../src/integrations/payment.ts";
import { MemoryKv, JsonFileKv } from "../src/integrations/persistence.ts";
import { newBusiness, addProduct } from "../src/auto-business.ts";

test("model mock + cost optimizer wiring", async () => {
  const c = new OpenAICompatibleClient(providerFromEnv("deepseek", {}));
  assert.equal(c.isMock, true);
  const r = await c.chatCheapest("hello", {estimatedInputTokens:1000,estimatedOutputTokens:500,minQuality:0.8});
  assert.equal(r.modelId,"deepseek-chat"); assert.ok(r.estimatedCostUsd>0); assert.match(r.text,/MOCK/);
});
test("model live call shape with fake fetch", async () => {
  let seen:any; const fake=async(url:string,init:any)=>{seen={url,init};return {ok:true,json:async()=>({choices:[{message:{content:"hi"}}],usage:{prompt_tokens:3,completion_tokens:2}})} as any};
  const c=new OpenAICompatibleClient({id:"x",baseUrl:"https://api.example.com/v1",apiKey:"test",models:[]},fake as any);
  const r=await c.chat("m1","ping"); assert.equal(r.text,"hi"); assert.match(seen.url,/chat\/completions/);
  assert.equal(seen.init.headers.authorization,"Bearer test");
});
test("static storefront + adapter", async () => {
  const b=newBusiness("b1","Shadab Store"); addProduct(b,{id:"p1",name:"<b>Kit</b>",priceUsd:499,costUsd:200,stock:5});
  const html=renderStorefrontHtml(b,{upiId:"demo@okbank"}); assert.match(html,/Shadab Store/); assert.doesNotMatch(html,/<b>Kit<\/b>/); assert.match(html,/upi:\/\/pay/);
  const files=new Map<string,string>(); const a=new StaticStoreAdapter(async(p,h)=>{files.set(p,h)});
  const {url}=await a.buildStore(b); assert.ok(files.get(url)!.includes("499"));
});
test("rest commerce mock without env", async () => {
  const a=new RestCommerceAdapter({}); const b=newBusiness("b2","S");
  assert.equal((await a.buildStore(b)).url,"mock://store/b2");
});
test("upi + payment mock + webhook verify", async () => {
  assert.match(upiPaymentLink({upiId:"demo@okbank",payeeName:"Cheapclic",amountInr:499}),/am=499\.00/);
  assert.throws(()=>upiPaymentLink({upiId:"bad",payeeName:"x",amountInr:1}));
  assert.equal((await new RazorpayAdapter().createOrder(499,"r1")).mock,true);
  assert.equal((await new StripeAdapter().createCheckout(10,"Kit","https://x/ok","https://x/no")).mock,true);
  const enc=new TextEncoder(); const key=await crypto.subtle.importKey("raw",enc.encode("secret"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode("body")))].map(x=>x.toString(16).padStart(2,"0")).join("");
  assert.equal(await verifyRazorpayWebhook("body",sig,"secret"),true);
  assert.equal(await verifyRazorpayWebhook("body","00","secret"),false);
});
test("persistence memory + json file kv", async () => {
  const m=new MemoryKv(); await m.set("k",{a:1}); assert.deepEqual(await m.get("k"),{a:1});
  let stored=""; const j=new JsonFileKv("x.json",{read:async()=>stored,write:async(_p,s)=>{stored=s}});
  await j.set("biz",{stage:"selling"}); assert.deepEqual(await j.get("biz"),{stage:"selling"}); assert.deepEqual(await j.keys(),["biz"]);
});
