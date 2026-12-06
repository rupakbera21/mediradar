# Changelog

## 0.1.0 — Initial MediRadar Implementation
- **Foundation & Branding**: Configured Next.js App Router, strict TypeScript, Tailwind CSS v4 PostCSS pipeline, security headers/CSP, and integrated supplied MediRadar brand assets (`MediRadar_Light_Mode.svg`, `MediRadar_Dark_Mode.svg`, `MediRadar_Tab_Icon.svg`, and PNG tab fallbacks).
- **Ledger & Data Model**: Implemented Zod schemas, integer paise currency, pack-size conversions, date-only calendar, daily event order, conservation invariant verification, and three seeded scenarios (`challenge_example`, `infeasible_case`, `district_network`).
- **Forecasting & FEFO Simulation**: Added regime-aware forecasting (`seasonal_naive`, `croston_sba`, `moving_average`, `low_info_fallback`) with strict `asOfDate` filtering and seeded forward FEFO Monte Carlo simulation.
- **Redistribution & Procurement**: Built constraint-aware redistribution planner (exact SKU, donor protection, cold-chain/storage/route capacity, shelf-life margin) and pack/budget-aware procurement planner.
- **AI Decision Intelligence**: Added Gemini primary (`@google/genai`) and Groq fallback adapters with 7 whitelisted read-only tools, grounding validation, Upstash Redis quota admission, circuit breaker, and deterministic engine fallback.
- **Workstation UI & Evaluation**: Built Command Center, Inventory & Detail (with Stock Runway SVG + table), Action Workbench (with local demo role authorization & audit trail), Scenario Lab, and Trust & Evidence screens.
