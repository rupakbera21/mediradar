"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  CheckCircle2,
  ClipboardList,
  Database,
  FlaskConical,
  Moon,
  Package,
  Printer,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import type {
  DemoRole,
  PurchaseProposal,
  ScenarioSpec,
  TransferProposal,
} from "@/types/domain";
import { formatInrFromPaise } from "@/lib/inventory/date";
import { getFacilityProductStockSummary, type LedgerState } from "@/lib/inventory/ledger";
import {
  canRolePerformAction,
  transitionPurchaseProposal,
  transitionTransferProposal,
} from "@/lib/inventory/workflow";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";
import { AiAssistantPanel } from "./AiAssistantPanel";
import { BrandLogo } from "./BrandLogo";
import { NetworkMap } from "./NetworkMap";
import { RiskBadge } from "./RiskBadge";
import { StockRunwayChart } from "./StockRunwayChart";

type NavTab = "command" | "inventory" | "workbench" | "scenario" | "trust";

export interface EvalSummaryReport {
  generatedAt: string;
  engineVersion: string;
  seedsCount: number;
  forecastBacktest: Array<{
    regime: string;
    seriesCount: number;
    mae: number;
    wape: number | null;
    leadTimeBrierScore: number;
    intervalCoverageP10P90: number;
  }>;
  networkPolicyComparison: {
    independentUnmetUnitsMean: number;
    coordinatedUnmetUnitsMean: number;
    independentExpiredUnitsMean: number;
    coordinatedExpiredUnitsMean: number;
    independentFillRate: number;
    coordinatedFillRate: number;
    coordinatedTransferCountMean: number;
  };
}

interface WorkspaceAppProps {
  initialEvalReport: EvalSummaryReport | null;
}

const DEFAULT_SPEC: ScenarioSpec = {
  scenarioId: "challenge_example",
  asOfDate: "2026-12-06",
  demandMultiplier: 1,
  supplierDelayDays: 0,
  targetFacilityIds: [],
  targetProductIds: [],
  closedRouteIds: [],
  coldChainExcursionBatchIds: [],
  horizonDays: 30,
  simulationPaths: 100,
  budgetLimitPaise: 25000000,
  seed: 202604,
};

const STORAGE_KEY = "mediradar:workspace:v1";

export function WorkspaceApp({ initialEvalReport }: WorkspaceAppProps) {
  const [activeTab, setActiveTab] = useState<NavTab>("command");
  const [spec, setSpec] = useState<ScenarioSpec>(DEFAULT_SPEC);
  const [customLedger, setCustomLedger] = useState<LedgerState | undefined>(undefined);
  const [transferOverrides, setTransferOverrides] = useState<Record<string, TransferProposal>>({});
  const [purchaseOverrides, setPurchaseOverrides] = useState<Record<string, PurchaseProposal>>({});
  const [role, setRole] = useState<DemoRole>("pharmacist");
  const [darkMode, setDarkMode] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [showAssistant, setShowAssistant] = useState(true);
  const [selectedPair, setSelectedPair] = useState<{ facilityId: string; productId: string } | null>({
    facilityId: "FAC-A",
    productId: "MED-X",
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [facilityFilter, setFacilityFilter] = useState<string>("ALL");
  const [workflowNotice, setWorkflowNotice] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Draft controls for Scenario Lab
  const [draftMultiplier, setDraftMultiplier] = useState(1);
  const [draftDelay, setDraftDelay] = useState(0);
  const [draftClosedRoute, setDraftClosedRoute] = useState<string>("");
  const [draftBudgetRupees, setDraftBudgetRupees] = useState(250000);

  // Sync theme & reduced motion classes on documentElement
  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem("mediradar:theme");
      if (savedTheme === "dark") {
        setDarkMode(true);
        document.documentElement.classList.add("dark");
      }
      const savedMotion = localStorage.getItem("mediradar:reduced_motion");
      if (savedMotion === "true") {
        setReducedMotion(true);
        document.documentElement.classList.add("reduced-motion");
      }
      const rawWs = localStorage.getItem(STORAGE_KEY);
      if (rawWs) {
        const parsed = JSON.parse(rawWs) as { version?: number; spec?: ScenarioSpec; role?: DemoRole };
        if (parsed.version === 1 && parsed.spec) {
          setSpec(parsed.spec);
          setDraftMultiplier(parsed.spec.demandMultiplier);
          setDraftDelay(parsed.spec.supplierDelayDays);
          setDraftBudgetRupees(Math.round(parsed.spec.budgetLimitPaise / 100));
        }
        if (parsed.role) setRole(parsed.role);
      }
    } catch {
      // Recover safely from corrupted storage
      localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, spec, role }));
    } catch {
      // Ignore storage quota errors
    }
  }, [spec, role]);

  const analysis: EngineAnalysisResult = useMemo(() => {
    return runSupplyAnalysis(spec, customLedger);
  }, [spec, customLedger]);

  // Baseline comparison for Scenario Lab using same seed
  const baselineComparison: EngineAnalysisResult | null = useMemo(() => {
    const isModified =
      draftMultiplier !== spec.demandMultiplier ||
      draftDelay !== spec.supplierDelayDays ||
      (draftClosedRoute !== "" && !spec.closedRouteIds.includes(draftClosedRoute)) ||
      draftBudgetRupees * 100 !== spec.budgetLimitPaise;
    if (!isModified && activeTab !== "scenario") return null;
    return runSupplyAnalysis({
      ...spec,
      demandMultiplier: draftMultiplier,
      supplierDelayDays: draftDelay,
      closedRouteIds: draftClosedRoute ? [draftClosedRoute] : [],
      budgetLimitPaise: Math.max(0, Math.round(draftBudgetRupees * 100)),
    });
  }, [activeTab, draftBudgetRupees, draftClosedRoute, draftDelay, draftMultiplier, spec]);

  const effectiveTransfers = useMemo(() => {
    return analysis.transferProposals.map((t) => transferOverrides[t.id] ?? t);
  }, [analysis.transferProposals, transferOverrides]);

  const effectivePurchases = useMemo(() => {
    return analysis.purchaseProposals.map((p) => purchaseOverrides[p.id] ?? p);
  }, [analysis.purchaseProposals, purchaseOverrides]);

  function switchScenarioPreset(scenarioId: ScenarioSpec["scenarioId"]) {
    const nextSpec: ScenarioSpec = {
      ...DEFAULT_SPEC,
      scenarioId,
      budgetLimitPaise: scenarioId === "district_network" ? 50000000 : 25000000,
    };
    setSpec(nextSpec);
    setCustomLedger(undefined);
    setTransferOverrides({});
    setPurchaseOverrides({});
    setDraftMultiplier(1);
    setDraftDelay(0);
    setDraftClosedRoute("");
    setDraftBudgetRupees(Math.round(nextSpec.budgetLimitPaise / 100));
    setFacilityFilter("ALL");
    setWorkflowNotice(null);
    if (scenarioId === "district_network") {
      setSelectedPair({ facilityId: "FAC-PHC1", productId: "SKU-ORS-20" });
    } else {
      setSelectedPair({ facilityId: "FAC-A", productId: "MED-X" });
    }
  }

  function toggleTheme() {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("mediradar:theme", next ? "dark" : "light");
  }

  function toggleReducedMotion() {
    const next = !reducedMotion;
    setReducedMotion(next);
    document.documentElement.classList.toggle("reduced-motion", next);
    localStorage.setItem("mediradar:reduced_motion", String(next));
  }

  function handleResetWorkspace() {
    localStorage.removeItem(STORAGE_KEY);
    switchScenarioPreset(spec.scenarioId);
    setWorkflowNotice({ type: "ok", text: "Workspace reset to clean seeded snapshot." });
  }

  function handleTransferAction(
    proposal: TransferProposal,
    action: "approve_transfer" | "reject_transfer" | "dispatch_transfer" | "receive_transfer" | "cancel_transfer"
  ) {
    const res = transitionTransferProposal({
      state: analysis.ledger,
      proposal,
      action,
      role,
      facilities: analysis.facilities,
      products: analysis.products,
      routes: analysis.routes,
    });
    if (!res.ok) {
      setWorkflowNotice({ type: "err", text: res.error ?? "Action rejected" });
      if (res.proposal) {
        setTransferOverrides((prev) => ({ ...prev, [proposal.id]: res.proposal! }));
      }
      return;
    }
    setCustomLedger(res.state);
    if (res.proposal) {
      setTransferOverrides((prev) => ({ ...prev, [proposal.id]: res.proposal! }));
    }
    setWorkflowNotice({
      type: "ok",
      text: `${action.replace("_", " ")} succeeded (${role}) — ledger rev ${res.state.revision}.`,
    });
  }

  function handlePurchaseAction(
    purchase: PurchaseProposal,
    action: "approve_purchase" | "place_purchase" | "receive_purchase" | "reject_purchase" | "cancel_purchase"
  ) {
    const res = transitionPurchaseProposal({
      state: analysis.ledger,
      purchase,
      action,
      role,
      products: analysis.products,
    });
    if (!res.ok) {
      setWorkflowNotice({ type: "err", text: res.error ?? "Purchase action rejected" });
      return;
    }
    setCustomLedger(res.state);
    if (res.purchase) {
      setPurchaseOverrides((prev) => ({ ...prev, [purchase.id]: res.purchase! }));
    }
    setWorkflowNotice({
      type: "ok",
      text: `${action.replace("_", " ")} succeeded (${role}) — ledger rev ${res.state.revision}.`,
    });
  }

  const facilityMap = useMemo(
    () => new Map(analysis.facilities.map((f) => [f.id, f])),
    [analysis.facilities]
  );
  const productMap = useMemo(
    () => new Map(analysis.products.map((p) => [p.id, p])),
    [analysis.products]
  );

  const filteredRisks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return analysis.risks.filter((r) => {
      if (facilityFilter !== "ALL" && r.facilityId !== facilityFilter) return false;
      if (!q) return true;
      const fac = facilityMap.get(r.facilityId);
      const prod = productMap.get(r.productId);
      return (
        r.facilityId.toLowerCase().includes(q) ||
        r.productId.toLowerCase().includes(q) ||
        (fac?.name.toLowerCase().includes(q) ?? false) ||
        (prod?.genericName.toLowerCase().includes(q) ?? false)
      );
    });
  }, [analysis.risks, facilityFilter, facilityMap, productMap, searchQuery]);

  const activeDetail = useMemo(() => {
    if (!selectedPair) return null;
    const risk = analysis.risks.find(
      (r) => r.facilityId === selectedPair.facilityId && r.productId === selectedPair.productId
    );
    const forecast = analysis.forecasts.find(
      (f) => f.facilityId === selectedPair.facilityId && f.productId === selectedPair.productId
    );
    const fac = facilityMap.get(selectedPair.facilityId);
    const prod = productMap.get(selectedPair.productId);
    if (!risk || !forecast || !fac || !prod) return null;
    return { risk, forecast, fac, prod };
  }, [analysis.forecasts, analysis.risks, facilityMap, productMap, selectedPair]);

  const navItems: Array<{ id: NavTab; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: "command", label: "Command Center", Icon: Activity },
    { id: "inventory", label: "Inventory & Detail", Icon: Package },
    { id: "workbench", label: "Action Workbench", Icon: ArrowRightLeft },
    { id: "scenario", label: "Scenario Lab", Icon: FlaskConical },
    { id: "trust", label: "Trust & Evidence", Icon: ClipboardList },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] lg:flex">
      {/* Desktop Persistent Sidebar */}
      <aside
        aria-label="Sidebar navigation and presets"
        className="no-print hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border-default)] lg:bg-[var(--bg-surface)]"
      >
        <div className="flex h-16 items-center border-b border-[var(--border-default)] px-4">
          <a href="#main-content" aria-label="MediRadar Home" className="inline-flex items-center">
            <BrandLogo variant="full" height={30} />
          </a>
        </div>

        <nav aria-label="Primary Navigation" className="flex-1 space-y-1 p-3">
          {navItems.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? "page" : undefined}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors duration-150 ${
                  active
                    ? "bg-[var(--brand-teal)] text-white"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-[var(--border-default)] p-3 text-xs">
          <div className="font-semibold text-[var(--text-secondary)]">Scenario Preset</div>
          <div className="grid gap-1">
            {(
              [
                ["challenge_example", "Challenge Example (3×3)"],
                ["infeasible_case", "Blocked / Infeasible Case"],
                ["district_network", "District Network (9×18)"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => switchScenarioPreset(id)}
                className={`rounded border px-2.5 py-1.5 text-left font-medium transition-colors ${
                  spec.scenarioId === id
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility & Simulated Network Bar */}
        <header className="no-print border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="lg:hidden">
                <BrandLogo variant="icon" height={28} />
              </div>
              <span className="inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
                <Database className="h-3.5 w-3.5 text-[var(--brand-teal)]" aria-hidden="true" />
                <span>Simulated Network</span>
              </span>
              <span className="text-xs text-[var(--text-secondary)]">
                As-of <strong className="font-mono-tabular text-[var(--text-primary)]">{analysis.ledger.asOfDate}</strong>
                {" · "}Rev <span className="font-mono-tabular">{analysis.revision}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="demo-role-select" className="text-xs text-[var(--text-secondary)]">
                Demo Role:
              </label>
              <select
                id="demo-role-select"
                value={role}
                onChange={(e) => setRole(e.target.value as DemoRole)}
                className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-xs font-medium"
              >
                <option value="pharmacist">Pharmacist</option>
                <option value="store_manager">Store Manager</option>
                <option value="district_officer">District Officer</option>
              </select>

              <button
                type="button"
                onClick={() => setShowAssistant((s) => !s)}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand-teal)]"
              >
                <Bot className="h-3.5 w-3.5 text-[var(--brand-teal)]" aria-hidden="true" />
                <span>{showAssistant ? "Hide AI" : "Show AI"}</span>
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={darkMode ? "Switch to light theme" : "Switch to dark theme"}
                className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] p-1.5 hover:border-[var(--brand-teal)]"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={toggleReducedMotion}
                aria-label="Toggle reduced motion"
                title="Toggle reduced motion"
                className={`rounded border px-2 py-1 text-xs ${
                  reducedMotion
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)]"
                }`}
              >
                {reducedMotion ? "Motion: Off" : "Motion: Auto"}
              </button>

              <button
                type="button"
                onClick={handleResetWorkspace}
                aria-label="Reset workspace"
                className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] px-2 py-1 text-xs hover:border-[var(--status-crit)]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          {/* Mobile Preset & Nav */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5 lg:hidden">
            {navItems.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  activeTab === id
                    ? "bg-[var(--brand-teal)] text-white"
                    : "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
            <select
              aria-label="Scenario preset"
              value={spec.scenarioId}
              onChange={(e) => switchScenarioPreset(e.target.value as ScenarioSpec["scenarioId"])}
              className="ml-auto rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-xs"
            >
              <option value="challenge_example">Challenge (3×3)</option>
              <option value="infeasible_case">Infeasible Case</option>
              <option value="district_network">District (9×18)</option>
            </select>
          </div>
        </header>

        {/* Main Content + Optional AI Side Panel */}
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 xl:flex-row">
          <main id="main-content" className="min-w-0 flex-1 space-y-4">
            {workflowNotice && (
              <div
                role="status"
                className={`flex items-center justify-between rounded border px-3 py-2 text-xs ${
                  workflowNotice.type === "ok"
                    ? "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    : "border-[var(--status-crit)] bg-[var(--status-crit-bg)] text-[var(--status-crit)]"
                }`}
              >
                <span>{workflowNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setWorkflowNotice(null)}
                  className="ml-2 font-semibold underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* TAB 1: COMMAND CENTER */}
            {activeTab === "command" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h1 className="text-xl font-semibold tracking-tight">Command Center</h1>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Ranked shortage &amp; expiry action queue across the simulated network.
                    </p>
                  </div>
                </div>

                {/* Compact Operational Summary Strip */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">Critical / High Risk</div>
                    <div className="mt-1 font-mono-tabular text-xl font-semibold">
                      {analysis.summary.criticalCount}{" "}
                      <span className="text-sm font-normal text-[var(--text-secondary)]">
                        / {analysis.summary.highRiskCount} high
                      </span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">Projected Unmet</div>
                    <div className="mt-1 font-mono-tabular text-xl font-semibold">
                      {analysis.summary.totalExpectedUnmetUnits}{" "}
                      <span className="text-xs font-normal text-[var(--text-secondary)]">units</span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">Expiry Risk Value</div>
                    <div className="mt-1 font-mono-tabular text-xl font-semibold">
                      {formatInrFromPaise(analysis.summary.totalExpectedExpiringValuePaise)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">Feasible Transfers</div>
                    <div className="mt-1 font-mono-tabular text-xl font-semibold">
                      {effectiveTransfers.length}
                      <span className="ml-1.5 text-xs font-normal text-[var(--text-secondary)]">
                        ({analysis.blockedNeeds.length} blocked)
                      </span>
                    </div>
                  </div>
                </div>

                {/* Exact 3x3 Challenge Stock Table when in Challenge or Infeasible Preset */}
                {(spec.scenarioId === "challenge_example" || spec.scenarioId === "infeasible_case") && (
                  <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold">
                          Challenge Network Stock Matrix (Usable On-Hand)
                        </h2>
                        <p className="text-xs text-[var(--text-secondary)]">
                          Reproduced from the canonical ledger as of{" "}
                          <span className="font-mono-tabular">{analysis.ledger.asOfDate}</span>.
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          <tr>
                            <th className="px-3 py-2">Product</th>
                            {analysis.facilities.map((f) => (
                              <th key={f.id} className="px-3 py-2">
                                {f.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-default)]">
                          {analysis.products.map((p) => (
                            <tr key={p.id}>
                              <td className="px-3 py-2 font-medium">
                                {p.genericName} ({p.baseUnit})
                              </td>
                              {analysis.facilities.map((f) => {
                                const s = getFacilityProductStockSummary(
                                  analysis.ledger,
                                  f.id,
                                  p.id
                                );
                                return (
                                  <td key={f.id} className="px-3 py-2 font-mono-tabular">
                                    {s.usableOnHand}
                                    {s.blockedUnits > 0 && (
                                      <span className="ml-1 text-[var(--status-crit)]">
                                        (+{s.blockedUnits} blocked)
                                      </span>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* What Needs Action Today */}
                <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                  <h2 className="text-sm font-semibold">What Needs Action Today</h2>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-2.5 py-2">Facility / Product</th>
                          <th className="px-2.5 py-2">ATP Stock</th>
                          <th className="px-2.5 py-2">Cover</th>
                          <th className="px-2.5 py-2">Risk</th>
                          <th className="px-2.5 py-2">Next Step</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-default)]">
                        {analysis.risks.slice(0, 8).map((r) => {
                          const fac = facilityMap.get(r.facilityId);
                          const prod = productMap.get(r.productId);
                          const hasTransfer = effectiveTransfers.some(
                            (t) => t.recipientFacilityId === r.facilityId && t.productId === r.productId
                          );
                          const isBlocked = analysis.blockedNeeds.some(
                            (b) => b.recipientFacilityId === r.facilityId && b.productId === r.productId
                          );
                          return (
                            <tr
                              key={`${r.facilityId}-${r.productId}`}
                              className="hover:bg-[var(--bg-subtle)]"
                            >
                              <td className="px-2.5 py-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedPair({
                                      facilityId: r.facilityId,
                                      productId: r.productId,
                                    });
                                    setActiveTab("inventory");
                                  }}
                                  className="text-left font-medium text-[var(--brand-teal)] hover:underline"
                                >
                                  {fac?.name ?? r.facilityId} — {prod?.genericName ?? r.productId}
                                </button>
                              </td>
                              <td className="px-2.5 py-2 font-mono-tabular">
                                {r.availableToPromiseUnits} {prod?.baseUnit}
                              </td>
                              <td className="px-2.5 py-2 font-mono-tabular">
                                {r.expectedCoverDays !== null ? `${r.expectedCoverDays}d` : "No demand"}
                              </td>
                              <td className="px-2.5 py-2">
                                <RiskBadge tier={r.riskTier} />
                              </td>
                              <td className="px-2.5 py-2">
                                {hasTransfer ? (
                                  <button
                                    type="button"
                                    onClick={() => setActiveTab("workbench")}
                                    className="font-medium text-[var(--brand-teal)] hover:underline"
                                  >
                                    Review Transfer
                                  </button>
                                ) : isBlocked ? (
                                  <button
                                    type="button"
                                    onClick={() => setActiveTab("workbench")}
                                    className="font-medium text-[var(--status-crit)] hover:underline"
                                  >
                                    Transfer Blocked → Procure
                                  </button>
                                ) : r.expectedExpiringUnits > 0 ? (
                                  <span className="text-[var(--status-warn)]">
                                    Expiry risk ({r.expectedExpiringUnits} {prod?.baseUnit})
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-secondary)]">Monitor</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Runway Chart + Network Map */}
                <div className="grid gap-4 lg:grid-cols-2">
                  {activeDetail && (
                    <StockRunwayChart
                      facilityName={activeDetail.fac.name}
                      product={activeDetail.prod}
                      forecast={activeDetail.forecast}
                      risk={activeDetail.risk}
                      batches={analysis.ledger.batches}
                      supplierOrders={analysis.ledger.supplierOrders}
                    />
                  )}
                  <NetworkMap
                    facilities={analysis.facilities}
                    routes={analysis.routes}
                    risks={analysis.risks}
                    transfers={effectiveTransfers}
                    selectedFacilityId={selectedPair?.facilityId ?? null}
                    onSelectFacility={(facId) => {
                      const firstRisk = analysis.risks.find((r) => r.facilityId === facId);
                      if (firstRisk) {
                        setSelectedPair({
                          facilityId: facId,
                          productId: firstRisk.productId,
                        });
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {/* TAB 2: INVENTORY & DETAIL */}
            {activeTab === "inventory" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="text-xl font-semibold tracking-tight">Inventory &amp; Batch Detail</h1>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="search"
                      aria-label="Filter inventory"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search facility or medicine..."
                      className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                    />
                    <select
                      aria-label="Filter by facility"
                      value={facilityFilter}
                      onChange={(e) => setFacilityFilter(e.target.value)}
                      className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                    >
                      <option value="ALL">All Facilities</option>
                      {analysis.facilities.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {activeDetail && (
                  <StockRunwayChart
                    facilityName={activeDetail.fac.name}
                    product={activeDetail.prod}
                    forecast={activeDetail.forecast}
                    risk={activeDetail.risk}
                    batches={analysis.ledger.batches}
                    supplierOrders={analysis.ledger.supplierOrders}
                  />
                )}

                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                  <h2 className="text-sm font-semibold">Facility-Product Risk &amp; Stock Ledger</h2>
                  <div className="mt-3 max-h-80 overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-2.5 py-2">Facility</th>
                          <th className="px-2.5 py-2">Product</th>
                          <th className="px-2.5 py-2">Usable</th>
                          <th className="px-2.5 py-2">Reserved</th>
                          <th className="px-2.5 py-2">ATP</th>
                          <th className="px-2.5 py-2">Expiring</th>
                          <th className="px-2.5 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-default)]">
                        {filteredRisks.slice(0, 40).map((r) => {
                          const fac = facilityMap.get(r.facilityId);
                          const prod = productMap.get(r.productId);
                          return (
                            <tr
                              key={`${r.facilityId}-${r.productId}`}
                              onClick={() =>
                                setSelectedPair({
                                  facilityId: r.facilityId,
                                  productId: r.productId,
                                })
                              }
                              className="cursor-pointer hover:bg-[var(--bg-subtle)]"
                            >
                              <td className="px-2.5 py-1.5">{fac?.name ?? r.facilityId}</td>
                              <td className="px-2.5 py-1.5 font-medium">
                                {prod?.genericName ?? r.productId}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono-tabular">{r.usableOnHandUnits}</td>
                              <td className="px-2.5 py-1.5 font-mono-tabular">{r.reservedUnits}</td>
                              <td className="px-2.5 py-1.5 font-mono-tabular">
                                {r.availableToPromiseUnits} {prod?.baseUnit}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono-tabular">
                                {r.expectedExpiringUnits > 0 ? r.expectedExpiringUnits : "0"}
                              </td>
                              <td className="px-2.5 py-1.5">
                                <RiskBadge tier={r.riskTier} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {analysis.dataQualityIssues.length > 0 && (
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                    <h2 className="text-sm font-semibold">Data Quality &amp; Quarantine Log</h2>
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          <tr>
                            <th className="px-2.5 py-1.5">Issue</th>
                            <th className="px-2.5 py-1.5">Raw Value</th>
                            <th className="px-2.5 py-1.5">Detected &amp; Accepted Result</th>
                            <th className="px-2.5 py-1.5">Quarantined</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-default)]">
                          {analysis.dataQualityIssues.map((dq) => (
                            <tr key={dq.id}>
                              <td className="px-2.5 py-1.5 font-mono-tabular">{dq.issueType}</td>
                              <td className="px-2.5 py-1.5">{dq.rawValue}</td>
                              <td className="px-2.5 py-1.5">{dq.acceptedResult}</td>
                              <td className="px-2.5 py-1.5">{dq.quarantined ? "Yes" : "No"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: ACTION WORKBENCH */}
            {activeTab === "workbench" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h1 className="text-xl font-semibold tracking-tight">Action Workbench</h1>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Local authorization demo (role: <strong>{role}</strong>). Approval creates a
                      reservation; dispatch moves stock in transit; receipt completes delivery.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="no-print inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--brand-teal)]"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Print Proposals</span>
                  </button>
                </div>

                {/* Print-only light-mode header */}
                <div className="hidden print:block border-b pb-3">
                  <BrandLogo variant="full" surface="light" height={28} />
                  <p className="mt-1 text-xs">
                    Simulated Network Proposal Sheet — As-of {analysis.ledger.asOfDate} (Rev{" "}
                    {analysis.revision})
                  </p>
                </div>

                {/* Blocked Transfers */}
                {analysis.blockedNeeds.length > 0 && (
                  <section className="rounded-lg border border-[var(--status-crit)] bg-[var(--status-crit-bg)] p-4">
                    <div className="flex items-center gap-2 text-sm font-semibold text-[var(--status-crit)]">
                      <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                      <span>Blocked Redistribution Needs (No Feasible Transfer)</span>
                    </div>
                    <div className="mt-2 space-y-2 text-xs">
                      {analysis.blockedNeeds.map((b) => (
                        <div
                          key={`${b.recipientFacilityId}-${b.productId}`}
                          className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[var(--text-primary)]"
                        >
                          <div className="font-semibold">
                            {facilityMap.get(b.recipientFacilityId)?.name ?? b.recipientFacilityId} —{" "}
                            {productMap.get(b.productId)?.genericName ?? b.productId} (
                            {b.uncoveredNeedUnits} units uncovered)
                          </div>
                          <ul className="mt-1 list-disc pl-4 text-[var(--text-secondary)]">
                            {b.reasons.map((r) => (
                              <li key={r}>{r}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Transfer Proposals */}
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold">
                    Redistribution Proposals ({effectiveTransfers.length})
                  </h2>
                  {effectiveTransfers.length === 0 ? (
                    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--text-secondary)]">
                      No feasible transfer proposals for the current scenario constraints.
                    </div>
                  ) : (
                    effectiveTransfers.map((t) => {
                      const prod = productMap.get(t.productId);
                      return (
                        <div
                          key={t.id}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-tabular font-semibold">{t.id}</span>
                                <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono-tabular font-semibold uppercase">
                                  {t.status}
                                </span>
                              </div>
                              <p className="mt-1 text-sm font-semibold">
                                {facilityMap.get(t.donorFacilityId)?.name} →{" "}
                                {facilityMap.get(t.recipientFacilityId)?.name}
                              </p>
                              <p className="mt-0.5 text-[var(--text-secondary)]">
                                {prod?.genericName}:{" "}
                                <strong className="font-mono-tabular text-[var(--text-primary)]">
                                  {t.quantity} {prod?.baseUnit}
                                </strong>{" "}
                                ({t.packs} packs) · Batch{" "}
                                <span className="font-mono-tabular">{t.batchId}</span> · Arrival{" "}
                                <span className="font-mono-tabular">{t.expectedArrivalDate}</span> ·
                                Transport {formatInrFromPaise(t.transportCostPaise)}
                              </p>
                            </div>

                            <div className="no-print flex flex-wrap gap-1.5">
                              {t.status === "draft" && (
                                <>
                                  <button
                                    type="button"
                                    disabled={!canRolePerformAction(role, "approve_transfer")}
                                    onClick={() => handleTransferAction(t, "approve_transfer")}
                                    className="rounded bg-[var(--brand-teal)] px-2.5 py-1 font-semibold text-white hover:bg-[var(--brand-teal-hover)] disabled:opacity-40"
                                  >
                                    Approve (Reserve)
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!canRolePerformAction(role, "reject_transfer")}
                                    onClick={() => handleTransferAction(t, "reject_transfer")}
                                    className="rounded border border-[var(--border-default)] px-2.5 py-1 hover:border-[var(--status-crit)] disabled:opacity-40"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                              {t.status === "approved" && (
                                <>
                                  <button
                                    type="button"
                                    disabled={!canRolePerformAction(role, "dispatch_transfer")}
                                    onClick={() => handleTransferAction(t, "dispatch_transfer")}
                                    className="rounded bg-[var(--brand-teal)] px-2.5 py-1 font-semibold text-white hover:bg-[var(--brand-teal-hover)] disabled:opacity-40"
                                  >
                                    Dispatch Shipment
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!canRolePerformAction(role, "cancel_transfer")}
                                    onClick={() => handleTransferAction(t, "cancel_transfer")}
                                    className="rounded border border-[var(--border-default)] px-2.5 py-1 disabled:opacity-40"
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}
                              {t.status === "dispatched" && (
                                <button
                                  type="button"
                                  disabled={!canRolePerformAction(role, "receive_transfer")}
                                  onClick={() => handleTransferAction(t, "receive_transfer")}
                                  className="rounded bg-[var(--status-ok)] px-2.5 py-1 font-semibold text-white disabled:opacity-40"
                                >
                                  Confirm Receipt
                                </button>
                              )}
                            </div>
                          </div>

                          <p className="mt-2 text-[var(--text-primary)]">{t.reason}</p>

                          <div className="mt-2 flex flex-wrap gap-2">
                            {t.constraintsChecked.map((c) => (
                              <span
                                key={c.name}
                                className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5"
                              >
                                <CheckCircle2
                                  className="h-3 w-3 text-[var(--status-ok)]"
                                  aria-hidden="true"
                                />
                                <span>{c.name}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })
                  )}
                </section>

                {/* Purchase Proposals */}
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">
                      Procurement Recommendations ({effectivePurchases.length})
                    </h2>
                    <span className="text-xs text-[var(--text-secondary)]">
                      Acquisition Spend:{" "}
                      <strong className="font-mono-tabular text-[var(--text-primary)]">
                        {formatInrFromPaise(analysis.summary.totalProcurementCostPaise)}
                      </strong>{" "}
                      · Remaining Budget:{" "}
                      <strong className="font-mono-tabular text-[var(--text-primary)]">
                        {formatInrFromPaise(analysis.summary.remainingBudgetPaise)}
                      </strong>
                    </span>
                  </div>

                  {effectivePurchases.slice(0, 12).map((p) => {
                    const prod = productMap.get(p.productId);
                    return (
                      <div
                        key={p.id}
                        className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono-tabular font-semibold">{p.id}</span>
                              <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono-tabular font-semibold uppercase">
                                {p.status}
                              </span>
                              {p.blockedByBudget && (
                                <span className="inline-flex items-center gap-1 text-[var(--status-crit)] font-semibold">
                                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                  Budget Capped
                                </span>
                              )}
                            </div>
                            <p className="mt-1 font-semibold">
                              {facilityMap.get(p.facilityId)?.name} — {prod?.genericName}:{" "}
                              <span className="font-mono-tabular">
                                {p.quantity} {prod?.baseUnit} ({p.packs} packs)
                              </span>{" "}
                              · Est.{" "}
                              <span className="font-mono-tabular">
                                {formatInrFromPaise(p.estimatedCostPaise)}
                              </span>
                            </p>
                            <p className="mt-0.5 text-[var(--text-secondary)]">{p.reason}</p>
                          </div>

                          <div className="no-print flex flex-wrap gap-1.5">
                            {p.status === "draft" && p.quantity > 0 && (
                              <button
                                type="button"
                                disabled={!canRolePerformAction(role, "approve_purchase")}
                                onClick={() => handlePurchaseAction(p, "approve_purchase")}
                                className="rounded bg-[var(--brand-teal)] px-2.5 py-1 font-semibold text-white disabled:opacity-40"
                              >
                                Approve
                              </button>
                            )}
                            {p.status === "approved" && (
                              <button
                                type="button"
                                disabled={!canRolePerformAction(role, "place_purchase")}
                                onClick={() => handlePurchaseAction(p, "place_purchase")}
                                className="rounded bg-[var(--brand-teal)] px-2.5 py-1 font-semibold text-white disabled:opacity-40"
                              >
                                Place (Simulated)
                              </button>
                            )}
                            {p.status === "placed" && (
                              <button
                                type="button"
                                disabled={!canRolePerformAction(role, "receive_purchase")}
                                onClick={() => handlePurchaseAction(p, "receive_purchase")}
                                className="rounded bg-[var(--status-ok)] px-2.5 py-1 font-semibold text-white disabled:opacity-40"
                              >
                                Receive Order
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>

                {/* Audit Trail */}
                {analysis.ledger.auditEvents.length > 0 && (
                  <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                    <h2 className="text-sm font-semibold">Local Authorization Audit Trail</h2>
                    <div className="mt-2 space-y-1.5 text-xs">
                      {analysis.ledger.auditEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                        >
                          <span>
                            <strong className="font-mono-tabular">{ev.action}</strong> by{" "}
                            <span className="font-semibold">{ev.role}</span> — {ev.reason}
                          </span>
                          <span className="font-mono-tabular text-[var(--text-secondary)]">
                            rev {ev.beforeRevision} → {ev.afterRevision}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* TAB 4: SCENARIO LAB */}
            {activeTab === "scenario" && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl font-semibold tracking-tight">Scenario Lab</h1>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Bounded counterfactual controls evaluated on the same exogenous random paths (seed{" "}
                    <span className="font-mono-tabular">{spec.seed}</span>).
                  </p>
                </div>

                <div className="grid gap-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="sc-multiplier"
                      className="flex justify-between text-xs font-medium"
                    >
                      <span>Demand Multiplier</span>
                      <span className="font-mono-tabular">{draftMultiplier.toFixed(2)}×</span>
                    </label>
                    <input
                      id="sc-multiplier"
                      type="range"
                      min="0.5"
                      max="3"
                      step="0.25"
                      value={draftMultiplier}
                      onChange={(e) => setDraftMultiplier(Number(e.target.value))}
                      className="mt-2 w-full"
                    />
                  </div>

                  <div>
                    <label htmlFor="sc-delay" className="flex justify-between text-xs font-medium">
                      <span>Supplier Delay</span>
                      <span className="font-mono-tabular">+{draftDelay} days</span>
                    </label>
                    <input
                      id="sc-delay"
                      type="range"
                      min="0"
                      max="21"
                      step="1"
                      value={draftDelay}
                      onChange={(e) => setDraftDelay(Number(e.target.value))}
                      className="mt-2 w-full"
                    />
                  </div>

                  <div>
                    <label htmlFor="sc-route" className="block text-xs font-medium">
                      Simulate Route Closure
                    </label>
                    <select
                      id="sc-route"
                      value={draftClosedRoute}
                      onChange={(e) => setDraftClosedRoute(e.target.value)}
                      className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                    >
                      <option value="">None (All Active)</option>
                      {analysis.routes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.id}: {r.fromFacilityId} → {r.toFacilityId}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="sc-budget" className="block text-xs font-medium">
                      Procurement Budget Cap (INR)
                    </label>
                    <input
                      id="sc-budget"
                      type="number"
                      min={0}
                      max={10000000}
                      step={5000}
                      value={draftBudgetRupees}
                      onChange={(e) => setDraftBudgetRupees(Number(e.target.value))}
                      className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-tabular text-xs"
                    />
                  </div>

                  <div className="flex items-center gap-2 sm:col-span-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSpec((prev) => ({
                          ...prev,
                          demandMultiplier: draftMultiplier,
                          supplierDelayDays: draftDelay,
                          closedRouteIds: draftClosedRoute ? [draftClosedRoute] : [],
                          budgetLimitPaise: Math.max(0, Math.round(draftBudgetRupees * 100)),
                        }));
                        setCustomLedger(undefined);
                        setTransferOverrides({});
                        setPurchaseOverrides({});
                        setWorkflowNotice({
                          type: "ok",
                          text: "Scenario parameters applied; pending proposals recalculated.",
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded bg-[var(--brand-teal)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--brand-teal-hover)]"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Apply Scenario</span>
                    </button>
                  </div>
                </div>

                {baselineComparison && (
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
                    <h2 className="text-sm font-semibold">Baseline vs. Preview Comparison</h2>
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          <tr>
                            <th className="px-3 py-2">Metric</th>
                            <th className="px-3 py-2">Current Active</th>
                            <th className="px-3 py-2">Counterfactual Preview</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-default)] font-mono-tabular">
                          <tr>
                            <td className="px-3 py-2 font-sans">Critical / High Pairs</td>
                            <td className="px-3 py-2">
                              {analysis.summary.criticalCount} / {analysis.summary.highRiskCount}
                            </td>
                            <td className="px-3 py-2">
                              {baselineComparison.summary.criticalCount} /{" "}
                              {baselineComparison.summary.highRiskCount}
                            </td>
                          </tr>
                          <tr>
                            <td className="px-3 py-2 font-sans">Expected Unmet Units</td>
                            <td className="px-3 py-2">{analysis.summary.totalExpectedUnmetUnits}</td>
                            <td className="px-3 py-2">
                              {baselineComparison.summary.totalExpectedUnmetUnits}
                            </td>
                          </tr>
                          <tr>
                            <td className="px-3 py-2 font-sans">Feasible Transfers</td>
                            <td className="px-3 py-2">{analysis.transferProposals.length}</td>
                            <td className="px-3 py-2">
                              {baselineComparison.transferProposals.length}
                            </td>
                          </tr>
                          <tr>
                            <td className="px-3 py-2 font-sans">Estimated Procurement</td>
                            <td className="px-3 py-2">
                              {formatInrFromPaise(analysis.summary.totalProcurementCostPaise)}
                            </td>
                            <td className="px-3 py-2">
                              {formatInrFromPaise(
                                baselineComparison.summary.totalProcurementCostPaise
                              )}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 5: TRUST & EVIDENCE */}
            {activeTab === "trust" && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl font-semibold tracking-tight">
                    Methodology, Boundaries &amp; Synthetic Evaluation
                  </h1>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Transparent assumptions, conservation invariants, and offline synthetic evaluation
                    metrics.
                  </p>
                </div>

                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs space-y-2">
                  <h2 className="text-sm font-semibold">Domain &amp; AI Guardrails</h2>
                  <ul className="list-disc pl-4 space-y-1 text-[var(--text-secondary)]">
                    <li>
                      All quantities, facilities, routes, and priority classes are synthetic.
                      MediRadar does not connect to real hospitals or place real orders.
                    </li>
                    <li>
                      Physical stock conservation holds across opening balances, external receipts,
                      dispensing, transfers, in-transit shipments, and expiry write-offs.
                    </li>
                    <li>
                      Forecasts fit strictly on observations at or before the selected{" "}
                      <span className="font-mono-tabular">asOfDate</span>. Uncertainty bands show
                      simulated dispersion, not clinical guarantees.
                    </li>
                    <li>
                      The AI assistant uses read-only typed tools and cannot approve, dispatch,
                      receive, or place orders.
                    </li>
                  </ul>
                </div>

                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs">
                  <h2 className="text-sm font-semibold">Offline Synthetic Evaluation Results</h2>
                  {!initialEvalReport ? (
                    <p className="mt-2 text-[var(--text-secondary)]">
                      Not evaluated yet. Run <code className="font-mono-tabular">npm run eval</code>{" "}
                      to generate <code className="font-mono-tabular">evals/results.json</code>.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-4">
                      <p className="text-[var(--text-secondary)]">
                        Evaluated at{" "}
                        <span className="font-mono-tabular">{initialEvalReport.generatedAt}</span> ·
                        Engine v{initialEvalReport.engineVersion} ·{" "}
                        <span className="font-mono-tabular">{initialEvalReport.seedsCount}</span>{" "}
                        paired seeds
                      </p>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left">
                          <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            <tr>
                              <th className="px-2.5 py-1.5">Regime</th>
                              <th className="px-2.5 py-1.5">Series</th>
                              <th className="px-2.5 py-1.5">MAE</th>
                              <th className="px-2.5 py-1.5">WAPE</th>
                              <th className="px-2.5 py-1.5">Lead-Time Brier</th>
                              <th className="px-2.5 py-1.5">P10–P90 Coverage</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-default)] font-mono-tabular">
                            {initialEvalReport.forecastBacktest.map((row) => (
                              <tr key={row.regime}>
                                <td className="px-2.5 py-1.5 font-sans">{row.regime}</td>
                                <td className="px-2.5 py-1.5">{row.seriesCount}</td>
                                <td className="px-2.5 py-1.5">{row.mae}</td>
                                <td className="px-2.5 py-1.5">
                                  {row.wape !== null ? `${(row.wape * 100).toFixed(1)}%` : "Undefined (0 demand)"}
                                </td>
                                <td className="px-2.5 py-1.5">{row.leadTimeBrierScore}</td>
                                <td className="px-2.5 py-1.5">
                                  {(row.intervalCoverageP10P90 * 100).toFixed(1)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3">
                          <div className="font-semibold">Independent Facility Replenishment</div>
                          <div className="mt-1 font-mono-tabular text-[var(--text-secondary)]">
                            Mean unmet: {initialEvalReport.networkPolicyComparison.independentUnmetUnitsMean} units ·
                            Expired: {initialEvalReport.networkPolicyComparison.independentExpiredUnitsMean} units ·
                            Fill rate: {(initialEvalReport.networkPolicyComparison.independentFillRate * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div className="rounded border border-[var(--brand-teal)] bg-[var(--bg-canvas)] p-3">
                          <div className="font-semibold text-[var(--brand-teal)]">
                            Coordinated Redistribution Enabled
                          </div>
                          <div className="mt-1 font-mono-tabular text-[var(--text-secondary)]">
                            Mean unmet: {initialEvalReport.networkPolicyComparison.coordinatedUnmetUnitsMean} units ·
                            Expired: {initialEvalReport.networkPolicyComparison.coordinatedExpiredUnitsMean} units ·
                            Fill rate: {(initialEvalReport.networkPolicyComparison.coordinatedFillRate * 100).toFixed(1)}%
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>

          {/* Right-hand AI Assistant Panel */}
          {showAssistant && (
            <aside
              aria-label="AI Decision Intelligence panel"
              className="no-print w-full shrink-0 xl:w-96"
            >
              <AiAssistantPanel
                spec={spec}
                onApplyScenarioPatch={(patch) => {
                  setSpec((prev) => ({
                    ...prev,
                    ...patch,
                  }));
                  if (patch.demandMultiplier !== undefined) setDraftMultiplier(patch.demandMultiplier);
                  if (patch.supplierDelayDays !== undefined) setDraftDelay(patch.supplierDelayDays);
                  setActiveTab("scenario");
                  setWorkflowNotice({
                    type: "ok",
                    text: "Applied assistant scenario preview to Scenario Lab.",
                  });
                }}
              />
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
