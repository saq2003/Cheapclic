# Cheapclic Advanced Features

New package added to the Cheapclic fork. Core logic is pure TypeScript
with no runtime dependencies; side effects (deploying stores, calling
models, driving a browser) are injected adapters implemented by the host app.

## Core working modules
- **3. Auto Business** (`src/auto-business.ts`) — business state machine
  (idea → store_built → products_listed → selling → reporting), product
  margin guard, orders, profit report. `StoreAdapter` is the hook for a
  real site builder / commerce API.
- **6. Team of Teams** (`src/team-of-teams.ts`) — CEO → sub-teams → agents,
  budget roll-up, skill+budget delegation, hierarchical report.
- **7. Cost Optimizer AI** (`src/cost-optimizer.ts`) — cheapest model that
  meets a quality floor; never silently drops quality; escalation ladder.
- **9. Auto Income Ideas** (`src/income-ideas.ts`) — evidence-backed scoring
  and ranking of researched opportunities + action plan. Research data is
  supplied by the caller; nothing is fabricated.

## Extensible modules
- **1. Self-improving** (`src/self-improving.ts`) — lesson log, repeated-failure
  patch proposals (human-approved, never auto-applied).
- **2. Multi-model debate** (`src/multi-model-debate.ts`) — confidence-weighted vote.
- **4. Memory** (`src/memory.ts`) — fact store API (swap in DB/vector store).
- **5/8. Computer + Voice/Video hooks** (`src/drivers.ts`) — driver interfaces.
- **10. Security guard** (`src/security-guard.ts`) — deny-by-default policy for
  spend/delete/external-send actions.

## Tests
```
node --test test/advanced.test.ts test/integration.test.ts test/audit-regression.test.ts
```
Covers cost selection, quality floor, team roll-up/delegation, idea ranking,
business workflow/report, guard policy, and debate judging.

## Integration (v0.2)
- **Dashboard UI** (`ui/index.html`) — standalone, openable in any browser:
  cost-optimizer calculator, team tree, income ranking, business pipeline,
  UPI link generator, localStorage memory. Serve: `npm run dashboard`.
- **Model** (`src/integrations/model.ts`) — OpenAI-compatible client,
  OpenAI/Gemini/DeepSeek presets, env keys, mock mode without key,
  wired to cost-optimizer (`chatCheapest`) + debate caller.
- **Store** (`src/integrations/store.ts`) — static storefront generator
  (real HTML files, UPI buy buttons) + generic REST commerce adapter.
- **Payment** (`src/integrations/payment.ts`) — UPI deep-link/QR payload,
  Razorpay order + Stripe checkout adapters, webhook HMAC verification.
- **Persistence** (`src/integrations/persistence.ts`) — JSON file,
  localStorage, and in-memory KV stores.
- Config: copy `.env.example` to `.env`, fill your own keys. Never commit keys.

## Honest status
Logic + integration code + dashboard + tests (12/12) working in mock/demo
mode. Going **live** needs the owner's own API keys/accounts: model provider
key, Razorpay/Stripe account, commerce endpoint, and hosting for the
storefront/dashboard. No real charges happen without those keys.
