# MediRadar — Medicine Supply Intelligence Platform

> **Simulated Network Notice**: MediRadar demonstrates supply-chain intelligence and decision workflows using **synthetic** datasets, facilities, logistics timings, and priority classes. It does **not** connect to real hospitals, place real orders, move real medicines, or provide patient treatment advice.

## What MediRadar Does
MediRadar helps a district pharmacist, store manager, or procurement officer detect medicine stockouts early, inspect FEFO expiry risks, prepare constraint-checked redistribution and procurement proposals, and explore counterfactual scenarios with a grounded AI assistant.

## Requirement Traceability Table

| Capability | Implemented Files | Tests | Demonstration Path |
| :--- | :--- | :--- | :--- |
| Predictive stockout intelligence | [forecaster.ts](src/lib/forecasting/forecaster.ts), [fefoSim.ts](src/lib/simulation/fefoSim.ts), [StockRunwayChart.tsx](src/components/StockRunwayChart.tsx) | [engine.test.ts](tests/engine.test.ts) | Command Center → "What Needs Action Today" → Inventory & Detail |
| Medicine expiry intelligence | [ledger.ts](src/lib/inventory/ledger.ts), [fefoSim.ts](src/lib/simulation/fefoSim.ts) | [engine.test.ts](tests/engine.test.ts) | Inventory & Detail → Expiry Risk & Batch Ledger |
| Smart redistribution | [redistribution.ts](src/lib/planning/redistribution.ts) | [engine.test.ts](tests/engine.test.ts) | Action Workbench → Redistribution Proposals & Blocked Needs |
| Procurement planning | [procurement.ts](src/lib/planning/procurement.ts) | [engine.test.ts](tests/engine.test.ts) | Action Workbench → Procurement Recommendations |
| AI decision intelligence | [providers.ts](src/lib/ai/providers.ts), [tools.ts](src/lib/ai/tools.ts), [grounding.ts](src/lib/ai/grounding.ts), [AiAssistantPanel.tsx](src/components/AiAssistantPanel.tsx) | [ai.test.ts](tests/ai.test.ts) | Right-hand Decision Intelligence Assistant Panel |
| Human authorization | [workflow.ts](src/lib/inventory/workflow.ts), [WorkspaceApp.tsx](src/components/WorkspaceApp.tsx) | [engine.test.ts](tests/engine.test.ts), [layout.spec.ts](tests/e2e/layout.spec.ts) | Top Role Selector → Action Workbench → Approve / Dispatch / Receive |
| Supplied 3×3 challenge example | [seed.ts](src/lib/data/seed.ts), [WorkspaceApp.tsx](src/components/WorkspaceApp.tsx) | [engine.test.ts](tests/engine.test.ts), [layout.spec.ts](tests/e2e/layout.spec.ts) | Preset: "Challenge Example (3×3)" on Command Center |

## Quick Start

```bash
npm install
npm run verify
npm run dev
```

Open `http://127.0.0.1:3000`.

## Configuration (Server-Only Environment Variables)
Copy `.env.example` to `.env.local` (or edit `.env.local` created during setup):
- `GEMINI_API_KEY`: Optional Google Gen AI key for primary assistant responses (`gemini-2.5-flash` default).
- `GROQ_API_KEY`: Optional Groq API key for fallback assistant responses (`llama-3.3-70b-versatile` default).
- `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`: Optional Upstash Redis credentials for distributed rate limiting & quota admission (`mediradar:*` keys). In production without Upstash Redis, paid LLM calls are disabled and the app serves grounded deterministic engine explanations.
- `GEMINI_MODEL`, `GROQ_MODEL`: Optional model overrides.

## Scripts
- `npm run dev` — Start Next.js development server
- `npm run build` — Production build
- `npm run start` — Serve production build
- `npm run typecheck` — Strict TypeScript check
- `npm run lint` — ESLint check
- `npm test` — Jest unit & accessibility tests
- `npm run test:coverage` — Jest coverage report
- `npm run test:e2e` / `npm run test:layout` — Playwright production browser & layout tests
- `npm run eval` — Run rolling-origin forecast backtest & 20-seed paired policy evaluation
- `npm run smoke` — Check `/api/health` readiness
- `npm run verify` — Run `typecheck`, `lint`, `test`, and `build`

## 90–120 Second Demo Walkthrough
1. **Challenge Example (3×3)**: On **Command Center**, inspect the exact stock table (`Medicine X`: 5, 100, 20) and Facility A's ~4-day runway.
2. **Detail & Runway**: Click **Facility A — Medicine X** to inspect the Stock Runway chart, P10–P90 uncertainty band, and "Why this estimate?" method details.
3. **Action Workbench**: Review `TRF-1-B-A` (30 tablets from Facility B's expiring batch). Switch role to `Pharmacist` and click **Approve (Reserve)**, then `Store Manager` → **Dispatch Shipment**, then `Pharmacist` → **Confirm Receipt**.
4. **Infeasible Case**: Switch preset to **Blocked / Infeasible Case** to verify that cold-chain/excursion/expiry constraints block unsafe transfers and surface procurement alternatives.
5. **AI Assistant & Scenario Lab**: Ask *"What if the supplier is 7 days late?"* in the assistant panel, inspect the tool trace, and click **Apply to Scenario Lab** to compare baseline vs. counterfactual.
6. **Trust & Evidence**: Open **Trust & Evidence** to inspect the synthetic evaluation metrics and conservation invariants.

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
