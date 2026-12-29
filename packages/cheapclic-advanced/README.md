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
node --test test/advanced.test.ts
```
Covers cost selection, quality floor, team roll-up/delegation, idea ranking,
business workflow/report, guard policy, and debate judging.

## Honest status
Domain logic + tests are working. UI wiring, persistence, real store/model/
browser drivers, and payments are **not** in this package yet — they plug in
through the adapter interfaces above and need host-app integration.
