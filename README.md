# MediRadar — Medicine Supply Intelligence Platform

> **Simulated Network Notice**: MediRadar demonstrates supply-chain intelligence and decision workflows using **synthetic** datasets, facilities, logistics timings, and priority classes. It does **not** connect to real hospitals, place real orders, move real medicines, or provide patient treatment advice.

## Repository Map
- `src/app/` — Next.js App Router pages (`page.tsx`, `layout.tsx`, `globals.css`) and Node-runtime API routes (`/api/health`, `/api/analysis`, `/api/ai`)
- `src/components/` — Shared UI (`BrandLogo`, `RiskBadge`, `StockRunwayChart`, `NetworkMap`, `AiAssistantPanel`, `WorkspaceApp`) and extracted screens (`src/components/screens/*`)
- `src/lib/inventory/` — Date-only calendar (`date.ts`), pack/unit conversions (`units.ts`), daily ledger & conservation (`ledger.ts`), and local demo role workflow (`workflow.ts`)
- `src/lib/forecasting/` & `src/lib/simulation/` — Regime-aware forecaster (`forecaster.ts`) and seeded FEFO Monte Carlo simulator (`fefoSim.ts`)
- `src/lib/planning/` — Deterministic redistribution (`redistribution.ts`), procurement (`procurement.ts`), and analysis orchestrator (`engine.ts`)
- `src/lib/ai/` — Shared read-only tools (`tools.ts`), metric-bound typed claim grounding (`grounding.ts`), and Gemini/Groq/engine orchestration (`providers.ts`)
- `src/lib/workspace/` — Zod-validated `localStorage` persistence (`persistence.ts`) and shared workspace hook (`useWorkspace.ts`)
- `src/lib/server/` — Stream-bounded body reader, Upstash Redis rate limiting/quota admission, and process-local circuit breaker (`admission.ts`)
- `src/types/domain.ts` — Canonical Zod schemas and TypeScript domain types
- `evals/` — Rolling-origin forecast & 20-seed paired policy evaluation (`run-evals.ts`, `results.json`)
- `tests/` — Jest unit/property/API/UI suites and Playwright browser/axe suites (`tests/e2e/layout.spec.ts`)
- `scripts/` — Operational & live-verification scripts (documented below)

## Requirement Traceability Table

| Capability | Implemented Files | Tests | Demonstration Path |
| :--- | :--- | :--- | :--- |
| Predictive stockout intelligence | [forecaster.ts](src/lib/forecasting/forecaster.ts), [fefoSim.ts](src/lib/simulation/fefoSim.ts), [StockRunwayChart.tsx](src/components/StockRunwayChart.tsx) | [engine.test.ts](tests/engine.test.ts), [properties.test.ts](tests/properties.test.ts) | Command Center → "What Needs Action Today" → Inventory & Detail |
| Medicine expiry intelligence | [ledger.ts](src/lib/inventory/ledger.ts), [fefoSim.ts](src/lib/simulation/fefoSim.ts) | [engine.test.ts](tests/engine.test.ts) | Inventory & Detail → Expiry Risk & Batch Ledger |
| Smart redistribution | [redistribution.ts](src/lib/planning/redistribution.ts) | [engine.test.ts](tests/engine.test.ts) | Action Workbench → Redistribution Proposals & Blocked Needs |
| Procurement planning | [procurement.ts](src/lib/planning/procurement.ts) | [engine.test.ts](tests/engine.test.ts) | Action Workbench → Procurement Recommendations |
| AI decision intelligence | [providers.ts](src/lib/ai/providers.ts), [tools.ts](src/lib/ai/tools.ts), [grounding.ts](src/lib/ai/grounding.ts), [AiAssistantPanel.tsx](src/components/AiAssistantPanel.tsx) | [ai.test.ts](tests/ai.test.ts), [api.test.ts](tests/api.test.ts) | Right-hand Decision Intelligence Assistant Panel |
| Human authorization | [workflow.ts](src/lib/inventory/workflow.ts), [useWorkspace.ts](src/lib/workspace/useWorkspace.ts), [ActionWorkbenchScreen.tsx](src/components/screens/ActionWorkbenchScreen.tsx) | [engine.test.ts](tests/engine.test.ts), [ui.test.tsx](tests/ui.test.tsx), [layout.spec.ts](tests/e2e/layout.spec.ts) | Top Role Selector → Action Workbench → Approve / Dispatch / Confirm Receipt |
| Supplied 3×3 challenge example | [seed.ts](src/lib/data/seed.ts), [CommandCenterScreen.tsx](src/components/screens/CommandCenterScreen.tsx) | [engine.test.ts](tests/engine.test.ts), [layout.spec.ts](tests/e2e/layout.spec.ts) | Preset: "Challenge Example (3×3)" on Command Center |

## Quick Start

```bash
npm install
npm run verify
npm run dev
```

Open `http://127.0.0.1:3000`.

## Configuration (Server-Only Environment Variables)
Copy `.env.example` to `.env.local` (never commit `.env.local`):
- `GEMINI_API_KEY`: Optional Google Gen AI key for primary assistant responses (`gemini-3.1-flash-lite-preview` default).
- `GROQ_API_KEY`: Optional Groq API key for fallback assistant responses (`openai/gpt-oss-120b` default).
- `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`: Optional Upstash Redis credentials for distributed rate limiting & quota admission (`mediradar:*` keys). In production without Upstash Redis, paid LLM calls are disabled and the app serves grounded deterministic engine explanations.
- `GEMINI_MODEL`, `GROQ_MODEL`: Optional model overrides.

## Maintained Scripts (`scripts/`)
- `scripts/smoke.ts` (`npm run smoke`): Read-only `GET /api/health` readiness check against `MEDIRADAR_URL` (default `http://127.0.0.1:3000`). Does not call LLM providers or mutate state.
- `scripts/live-verify.ts` (`npx tsx scripts/live-verify.ts`): Bounded manual live-integration check against Gemini, Groq, and Upstash Redis using `.env.local`. Contacts live providers and increments `mediradar:rl`/`mediradar:quota` counters; never prints secrets.
- `scripts/live-browser-check.ts` (`npx tsx scripts/live-browser-check.ts`): Bounded Playwright check exercising live assistant prompts against a running server (`http://127.0.0.1:4100`). Contacts live providers; saves screenshot to OS temp dir.

## Testing, Coverage & Accessibility
- `npm run verify`: Runs `typecheck`, `lint`, Jest unit/integration tests, and `next build`.
- `npm run test:coverage`: Runs 7 Jest suites (`engine.test.ts`, `properties.test.ts`, `api.test.ts`, `ai.test.ts`, `ui.test.tsx`, `inventory-coverage.test.ts`, `server-ai-coverage.test.ts`; 55 tests) enforcing **100% statements, 100% branches, 100% functions, and 100% lines** across `src/lib/**/*.ts` and `src/app/api/**/*.ts` (UI components are exercised separately via Testing Library + `jest-axe` and Playwright, outside Jest's `collectCoverageFrom` globs).
- `npm run test:layout` / `npm run test:e2e`: Runs 4 Playwright tests (`desktop-chrome` `1280×800` and `mobile-chrome` `390×844`) against `next start` with `@axe-core/playwright`, keyboard navigation, 640 CSS px (200% desktop zoom equivalent) & 320 CSS px reflow, OS `prefers-reduced-motion: reduce`, live-region non-duplication, and accessibility persistence.
- **Accessibility Settings**: Persisted in `localStorage` (`mediradar:theme`, `mediradar:reduced_motion`, `mediradar:high_contrast`, `mediradar:text_size`, `mediradar:readable_font`). `Wide Spacing` adjusts letter/word/line spacing for readability; it is not a medical or dyslexia treatment claim.

| WCAG 2.2 AA Verification Area | Method | Evidence |
| :--- | :--- | :--- |
| Automated DOM & ARIA rules (5 screens; light, light HC, dark, dark HC) | `@axe-core/playwright` + `jest-axe` | 0 violations across all 5 screens in `layout.spec.ts` & `ui.test.tsx`; `incomplete` items (canvas/SVG/gradient `color-contrast`, `label-content-name-mismatch`) inspected with 0 defects |
| Color contrast (dark `#35B8AF` primary buttons, high-contrast mode) | Browser computed styles + `axe-core` | `#07131E` on `#35B8AF` (`8.5:1`), `#07131E` on `#34D399` (`10.3:1`) |
| Keyboard navigation, skip link, disclosures, OS reduced motion & live regions | Browser Playwright (`emulateMedia` + DOM checks) | `Tab` to skip link, `Enter` tab switch, `aria-expanded`/`aria-controls`, `prefers-reduced-motion: reduce`, single `role="status"` live region |
| Reflow (320 CSS px & 640 CSS px) & Large Text (`112.5%`) | Browser Playwright + screenshot inspection | `scrollWidth <= clientWidth + 1` at `640×640` and `320×640` with Large Text active (native browser `Ctrl`+`+` zoom is outside headless Chromium automation) |

## Evaluation & Forecasting Results (Synthetic Data)
All evaluation metrics are computed on **synthetic** district data (`npm run eval`, [EVALUATION.md](docs/EVALUATION.md)):
- **Intermittent-demand baseline comparison** (308 held-out observations, ~72% zero days / ~28% burst days): daily WAPE exceeds 100% for all smooth daily-mean point forecasts because each zero day incurs `|0 - mean|` error:
  - `croston_sba`: MAE `2.177`, WAPE `124.4%`
  - `moving_average` (14-day): MAE `2.073`, WAPE `118.5%`
  - `seasonal_naive`: MAE `2.399`, WAPE `137.1%`
- **Interval-coverage limitation**: Smooth series report `99.1%` P10–P90 empirical coverage because coverage measures discrete integer `dispensedUnits` falling inside `[Math.floor(P10), Math.ceil(P90)]` with a `0.35` minimum `stdDev` floor on low-count uniform-noise series (`0.75–1.25×`), which is wider than a continuous 80% normal interval.
- **20-seed paired policy evaluation**: Over 14 days with identical latent demand draws, independent replenishment averaged `1219.5` unmet units (`78.06%` fill rate) vs. coordinated redistribution `371.6` unmet units (`93.31%` fill rate, `48.4` mean transfers).

## Limitations
- All data, facilities, routes, and priority classes are synthetic.
- Local demo roles and `localStorage` persistence demonstrate authorization workflow, not production multi-user security or tamper-proof auditing.
- Redistribution uses a deterministic constraint-aware heuristic rather than a global MILP solver.
- Production CSP omits `unsafe-eval` and enforces `frame-ancestors 'none'`, while retaining `'unsafe-inline'` for Next.js inline hydration/theme scripts (nonce-based CSP would require dynamic per-request nonces and is left out of scope).
