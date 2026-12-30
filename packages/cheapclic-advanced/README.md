# Cheapclic Advanced Features (`@cheapclic/advanced`)

Standalone package added in the Cheapclic fork. Core modules are pure TypeScript
with zero runtime dependencies; side effects (deploying stores, calling models,
charging payments, driving browser/voice/video) use injected adapters. Node-only
filesystem helpers live under the `@cheapclic/advanced/node` subpath so browser
bundles never import `node:fs`.

## Requirements
- **Node.js `>=24.11.0`** (uses native TypeScript stripping for `node --test`)

## Core Modules
- **Auto Business** (`src/auto-business.ts`) — validated state machine
  (`idea → store_built → products_listed → selling → reporting` + exact
  `pausedFrom` resume), integer-cents profit report with snapshotted order costs,
  full order lifecycle (`markOrderPaid`, `fulfillOrder`, `cancelOrder`,
  `refundOrder` with stock restore & optional `SecurityGuard` approval tokens),
  product update/restock/remove helpers, and `deployStore` orchestrator.
- **Team of Teams** (`src/team-of-teams.ts`) — CEO → sub-teams → agents with
  iterative cycle-safe traversal, diamond/duplicate-ID rejection, `TeamHierarchy`
  registry, `recordSpend`/`setBudget`, word-boundary + explicit `skills`
  delegation (direct or recursive, optional reservation), and O(N) `report()`.
- **Cost Optimizer AI** (`src/cost-optimizer.ts`) — micro-dollar exact cost
  comparison, `maxOutputTokens` check, `computeActualCostUsd()` with cached input
  rates, quality-floor enforcement, Pareto strictly-increasing-quality
  `escalationLadder()`, and `nextEscalationStep()`.
- **Auto Income Ideas** (`src/income-ideas.ts`) — normalized weighted scoring
  (`ScoreWeights` + `IdeaVerdict`), evidence-first ranking, verdict-gated action
  plans, `ResearchAdapter` interface, URL validator, and `handoffToAutoBusiness()`.

## Extensible & Safety Modules
- **Self-Improving** (`src/self-improving.ts`) — bounded, deduplicated
  `LessonLog` with control-char sanitization, `failureRate()`, structured
  `PatchProposal` lifecycle (`approvePatch`/`rejectPatch` with optional
  `SecurityGuard`), and JSON serialization.
- **Multi-Model Debate** (`src/multi-model-debate.ts`) — deduplicated fan-out,
  per-call `AbortSignal` timeouts, `maxModels`/`maxRounds`/`maxCostUsd` guards,
  multi-round critique/revision, normalized clustering, quorum & tie detection,
  `AggregateError` diagnostics, and `debateDetailed()`.
- **Memory** (`src/memory.ts`) — company/agent-scoped `AgentMemory` with bounded
  LRU eviction, TTL expiration, ranked multi-word `recall()`, JSON serialization,
  and async `MemoryStore` (`InMemoryMemoryStore`, `KvMemoryStore`).
- **Drivers** (`src/drivers.ts`) — discriminated-union `ComputerAction`,
  `VoiceDriver`, `VideoDriver`, `Guarded*Driver` wrappers enforcing
  `SecurityGuard`, and mock reference drivers.
- **Security Guard** (`src/security-guard.ts`) — **fail-closed** policy engine
  backed by real JS `#` private fields, plain-object anti-TOCTOU snapshots,
  cumulative per-agent/global spend tracking in integer cents, sensitive-path &
  secret-pattern checks, and single-use approval tokens.

## Integrations (`src/integrations/`)
- **URL Safety** (`url-safety.ts`) — shared HTTPS-only SSRF/metadata/redirect
  validation and bounded error body reader.
- **Model** (`model.ts`) — OpenAI-compatible client with OpenAI/Gemini/DeepSeek
  presets, private `#apiKey`, retries/429 backoff, timeouts, response validation,
  `max_tokens` capping, actual usage cost accounting, and safe `debateCaller()`.
- **Store** (`store.ts`) — XSS-safe static storefront generator (requiring
  explicit INR pricing or `inrPerUsd` for `cu=INR` UPI links) + SSRF-safe
  `RestCommerceAdapter` + `StaticStoreAdapter` with product upsert.
- **Payment** (`payment.ts`) — UPI deep-link/QR payload with exact decimal
  minor-unit conversion, Razorpay Orders + hosted Payment Links, Stripe Checkout
  with `Idempotency-Key`, fail-closed HMAC-SHA256 webhook verification (raw
  bytes, future-skew & replay checks), and `createWebhookReplayGuard()`.
- **Persistence** (`persistence.ts` + `src/node.ts`) — browser-safe `MemoryKv`,
  `LocalStorageKv`, `JsonFileKv` (async mutex, null-prototype, `ENOENT`-only
  empty fallback), `scopeKv()`, and confined atomic `nodeJsonFileKv(relPath, baseDir)`.

## Commands
Run tests (from repo root or package directory):
```sh
pnpm --filter @cheapclic/advanced test
```
Run the standalone demo dashboard (zero external dependencies):
```sh
pnpm --filter @cheapclic/advanced dashboard
```
Note: `ui/index.html` is a standalone static demo using local browser state and
does not import `src/`. To run Node code against real keys, copy `.env.example`
to `.env`, fill your own keys (never commit `.env`), and launch Node with
`node --env-file=.env ...`.

## Honest Status
All modules, security hardening, mock adapters, standalone demo UI, and unit /
integration / regression test suites run cleanly in mock/demo mode without
external API keys. Going live in production requires owner-supplied API keys,
merchant accounts, and wiring into Paperclip's PostgreSQL schema and plugin/route
layers.
