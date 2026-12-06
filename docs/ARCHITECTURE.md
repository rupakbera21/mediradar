# MediRadar Architecture & Design System

> **Simulated Network Notice**: All datasets, facilities, logistics timings, priority classes, and impact measurements in MediRadar are synthetic. MediRadar does not connect to real hospitals, place real orders, move real medicines, or provide patient treatment advice.

## 1. System Architecture & Boundaries

```mermaid
flowchart LR
  UI["Next.js App Router UI<br/>(Workspace State & Review Flow)"]
  API["Thin Node API Routes<br/>(/api/health, /api/analysis, /api/ai)"]
  Eng["Pure TypeScript Engines<br/>(Ledger, Forecasting, FEFO Sim, Planner, Procurement)"]
  AI["Bounded AI Coordinator<br/>(Gemini Primary -> Groq Fallback -> Engine Explanation)"]
  Tools["Whitelisted Read-Only Tools<br/>(getStock, getForecast, listAtRisk, getBatches, compareFacilities, getProposal, previewScenario)"]
  Adm["Admission & Rate Limit<br/>(Upstash Redis mediradar:* / Local Circuit Breaker)"]

  UI -->|"Validated ScenarioSpec & Ledger Snapshot"| API
  API --> Eng
  API --> Adm
  API --> AI
  AI -->|"Typed Tool Calls"| Tools
  Tools --> Eng
```

### Key Ownership Boundaries
- **Pure Engines (`src/lib/inventory`, `src/lib/forecasting`, `src/lib/simulation`, `src/lib/planning`)**: Pure TypeScript functions with zero framework imports. Deterministic given `(seed, scenarioSpec, ledgerEvents, asOfDate)`.
- **Server Re-computation (`src/app/api/*`)**: Recomputes authoritative engine results from validated `ScenarioSpec` and ledger snapshot/revision; never trusts client-supplied risk metrics or quantities.
- **AI Grounding (`src/lib/ai`)**: Read-only or preview/draft tools only. No `approve`, `dispatch`, `receive`, or `placeOrder` tools. Numeric values, dates, facility names, and product names are grounded against typed `Fact` objects.
- **Workspace Persistence**: Single-writer browser `localStorage` with schema version, revision counter, and corrupt-state recovery. Local roles (`pharmacist`, `store_manager`, `district_officer`) demonstrate authorization workflow, not production authentication.

## 2. Daily Ledger Event Order & Conservation Invariant

```mermaid
flowchart TD
  S1["1. Opening Expiry & Status Updates"] --> S2["2. Receive Eligible Inbound Arrivals"]
  S2 --> S3["3. Apply Authorized Dispatches & Reservations"]
  S3 --> S4["4. Fulfill Demand via Eligible FEFO Stock"]
  S4 --> S5["5. Record Unmet Demand, Closing Balances & Expiry Write-offs"]
```

### Conservation Invariant (per SKU across network)
`Initial Physical Stock + External Receipts + Positive Adjustments = Physical Stock at Facilities + Stock in Transit + Dispensed Units + Expired/Disposed Units + Negative Adjustments`

Reservations are a subset of physical stock and never create additional physical inventory.

## 3. Design Tokens (Light & Dark)

| Token | Light Mode | Dark Mode | Purpose |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#F6F8FB` | `#0B1320` | Primary application canvas |
| `--bg-surface` | `#FFFFFF` | `#111C2E` | Cards, panels, tables |
| `--bg-subtle` | `#EEF2F7` | `#18253B` | Secondary surfaces, headers |
| `--border-default` | `#D5DEE9` | `#24344D` | Structural hairlines (1px) |
| `--text-primary` | `#132238` | `#E8EFF7` | Primary headings and body |
| `--text-secondary` | `#53627A` | `#9FB0C7` | Metadata, labels, captions |
| `--brand-teal` | `#0B7285` | `#35B8AF` | Primary actions, active nav, brand accent |
| `--status-warn` | `#9A5B00` | `#F5B841` | Warning / expiry / moderate risk |
| `--status-crit` | `#B42318` | `#F97066` | Critical shortage / blocked constraint |
| `--status-ok` | `#0E7449` | `#34D399` | Healthy cover / verified / approved |

- **Typography**: System humanist sans (`Manrope` / `Segoe UI` / `system-ui` fallback) for UI text; tabular monospace (`IBM Plex Mono` / `Consolas` / `ui-monospace` fallback) for quantities, dates, costs, and revisions.
- **Spacing & Radius**: 4 px base grid; 6 px–8 px radius on surfaces; 140–220 ms CSS transitions respecting `prefers-reduced-motion`.

## 4. Low-Fidelity Screen Layouts

```mermaid
flowchart TB
  subgraph Desktop["Desktop Workstation (1280px+)"]
    direction LR
    Sidebar["Sidebar (220px)<br/>- Brand Logo<br/>- Command Center<br/>- Inventory<br/>- Action Workbench<br/>- Scenario Lab<br/>- Trust & Evidence<br/>- AI Assistant Toggle"]
    Main["Primary Content Area<br/>- Simulated Network Banner + As-Of Date + Role Selector<br/>- Page Header & Filters<br/>- Ranked Action Queue / Runway Chart / Workbench"]
    Drawer["Optional Side Drawer<br/>- Medicine Detail / Proposal Evidence / AI Assistant"]
    Sidebar --- Main --- Drawer
  end
```

```mermaid
flowchart TB
  subgraph Mobile["Mobile Single-Column (390px)"]
    MHead["Compact Header: Tab Icon + Title + Role/Date Pill"]
    MBanner["Simulated Network Notice"]
    MContent["Single-Column Cards & Contained Tables"]
    MNav["Bottom / Compact Primary Nav"]
    MHead --> MBanner --> MContent --> MNav
  end
```
