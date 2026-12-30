import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatibleClient, providerFromEnv } from "../src/integrations/model.ts";
import { renderStorefrontHtml, StaticStoreAdapter, RestCommerceAdapter } from "../src/integrations/store.ts";
import { upiPaymentLink, RazorpayAdapter, StripeAdapter, verifyRazorpayWebhook, verifyStripeWebhook } from "../src/integrations/payment.ts";
import { MemoryKv, JsonFileKv, LocalStorageKv, scopeKv } from "../src/integrations/persistence.ts";
import { newBusiness, addProduct, transition } from "../src/auto-business.ts";

test("model mock + cost optimizer wiring", async () => {
  const c = new OpenAICompatibleClient(providerFromEnv("deepseek", {}));
  assert.equal(c.isMock, true);
  const r = await c.chatCheapest("hello", { estimatedInputTokens: 1000, estimatedOutputTokens: 500, minQuality: 0.8 });
  assert.equal(r.modelId, "deepseek-chat");
  assert.equal(r.mock, true);
  assert.equal(r.estimatedCostUsd, 0.00082);
  assert.match(r.text, /MOCK/);
});

test("model live call shape with fake fetch and actual cost accounting", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fake = async (url: string | URL | Request, init?: RequestInit) => {
    seen = { url: String(url), init: init ?? {} };
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "hi" } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    } as Response;
  };
  const c = new OpenAICompatibleClient(
    {
      id: "x",
      baseUrl: "https://api.example.com/v1",
      apiKey: "test",
      models: [{ id: "m1", inputCostPer1M: 1, outputCostPer1M: 2, quality: 0.9, contextTokens: 10000 }],
    },
    fake as typeof fetch,
  );
  const r = await c.chatCheapest("ping", { estimatedInputTokens: 10, estimatedOutputTokens: 5, minQuality: 0.8 });
  assert.equal(r.text, "hi");
  assert.equal(r.mock, false);
  assert.equal(r.actualCostUsd, 0.000007);
  assert.match(seen!.url, /chat\/completions/);
  assert.equal(seen!.init.method, "POST");
  assert.equal((seen!.init.headers as Record<string, string>).authorization, "Bearer test");
  assert.equal(seen!.init.redirect, "error");
  const parsedBody = JSON.parse(String(seen!.init.body));
  assert.equal(parsedBody.max_tokens, 5);
});

test("static storefront + adapter with safe INR UPI links and product upsert", async () => {
  const b = newBusiness("b1", "Shadab Store");
  transition(b, "store_built");
  const p1 = addProduct(b, { id: "p1", name: "<b>Kit</b>", priceUsd: 499, costUsd: 200, stock: 5 });
  const html = renderStorefrontHtml(b, { currency: "INR", upiId: "demo@okbank" });
  assert.match(html, /Shadab Store/);
  assert.match(html, /&lt;b&gt;Kit&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>Kit<\/b>/);
  assert.match(html, /upi:\/\/pay\?pa=demo%40okbank/);
  // USD currency without priceInr or inrPerUsd must NOT emit cu=INR using USD numeric price
  const usdHtml = renderStorefrontHtml(b, { currency: "$", upiId: "demo@okbank" });
  assert.doesNotMatch(usdHtml, /upi:\/\/pay/);

  const files = new Map<string, string>();
  const a = new StaticStoreAdapter(
    async (p, h) => {
      files.set(p, h);
    },
    { currency: "INR", upiId: "demo@okbank" },
  );
  const { url } = await a.buildStore(b);
  assert.equal(url, "store/b1/index.html");
  assert.ok(files.get(url)!.includes("499.00"));
  await a.publishProduct(b, { id: "p2", name: "Add-on", priceUsd: 199, costUsd: 50, stock: 2 });
  assert.ok(files.get(url)!.includes("Add-on"));
  assert.equal(p1.id, "p1");
});

test("rest commerce mock without env", async () => {
  const a = new RestCommerceAdapter({});
  const b = newBusiness("b2", "S");
  assert.equal((await a.buildStore(b)).url, "mock://store/b2");
});

test("upi + payment mock + webhook verify", async () => {
  assert.match(
    upiPaymentLink({ upiId: "demo@okbank", payeeName: "Cheapclic", amountInr: 499 }),
    /pa=demo%40okbank&pn=Cheapclic&am=499\.00&cu=INR/,
  );
  assert.throws(() => upiPaymentLink({ upiId: "bad", payeeName: "x", amountInr: 1 }), /invalid UPI id/);
  const rz = await new RazorpayAdapter().createOrder(499, "r1");
  assert.equal(rz.mock, true);
  assert.equal(rz.id, "mock_order_r1");
  assert.equal(rz.provider, "razorpay");
  const st = await new StripeAdapter().createCheckout(10, "Kit", "https://x/ok", "https://x/no");
  assert.equal(st.mock, true);
  assert.equal(st.id, "mock_cs");
  assert.equal(st.provider, "stripe");

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode("secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode("body")))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  assert.equal(await verifyRazorpayWebhook("body", sig, "secret"), true);
  assert.equal(await verifyRazorpayWebhook("body", sig.toUpperCase(), "secret"), true);
  assert.equal(await verifyRazorpayWebhook("body", "00", "secret"), false);
  const now = Math.floor(Date.now() / 1000);
  const stSig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${now}.body`)))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  assert.equal(await verifyStripeWebhook("body", `t=${now}, v1=${stSig}`, "secret", 300, now), true);
});

test("persistence memory, localStorage, scoped kv, and json file kv", async () => {
  const m = new MemoryKv();
  await m.set("k", { a: 1 });
  assert.deepEqual(await m.get("k"), { a: 1 });
  const tenantA = scopeKv(m, "acme");
  const tenantB = scopeKv(m, "globex");
  await tenantA.set("mode", "a");
  await tenantB.set("mode", "b");
  assert.equal(await tenantA.get("mode"), "a");
  assert.equal(await tenantB.get("mode"), "b");

  const backing = new Map<string, string>();
  const fakeLs = {
    get length() { return backing.size; },
    key: (i: number) => [...backing.keys()][i] ?? null,
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    removeItem: (k: string) => { backing.delete(k); },
  };
  const lskv = new LocalStorageKv("cc:", fakeLs);
  await lskv.set("k1", [1, 2]);
  assert.deepEqual(await lskv.get("k1"), [1, 2]);
  assert.deepEqual(await lskv.keys(), ["k1"]);
  await assert.rejects(() => lskv.set("bad", undefined), /cannot store undefined/);

  let stored = "";
  const j = new JsonFileKv("x.json", {
    read: async () => stored,
    write: async (_p, s) => { stored = s; },
  });
  await j.set("biz", { stage: "selling" });
  assert.deepEqual(await j.get("biz"), { stage: "selling" });
  assert.deepEqual(await j.keys(), ["biz"]);
});
