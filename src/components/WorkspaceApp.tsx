"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRightLeft,
  Bot,
  ClipboardList,
  Database,
  FlaskConical,
  Moon,
  Package,
  RotateCcw,
  Sun,
} from "lucide-react";
import type { DemoRole, ScenarioSpec } from "@/types/domain";
import { useWorkspace } from "@/lib/workspace/useWorkspace";
import { AiAssistantPanel } from "./AiAssistantPanel";
import { BrandLogo } from "./BrandLogo";
import { ActionWorkbenchScreen } from "./screens/ActionWorkbenchScreen";
import { CommandCenterScreen } from "./screens/CommandCenterScreen";
import { InventoryDetailScreen } from "./screens/InventoryDetailScreen";
import { ScenarioLabScreen } from "./screens/ScenarioLabScreen";
import { TrustEvidenceScreen, type EvalSummaryReport } from "./screens/TrustEvidenceScreen";

type NavTab = "command" | "inventory" | "workbench" | "scenario" | "trust";

interface WorkspaceAppProps {
  initialEvalReport: EvalSummaryReport | null;
}

/** Top-level MediRadar workstation shell composing the 5 operational screens, role selector, and AI panel. */
export function WorkspaceApp({ initialEvalReport }: WorkspaceAppProps) {
  const {
    spec,
    role,
    setRole,
    analysis,
    customLedger,
    activeTransfers,
    completedTransfers,
    activePurchases,
    completedPurchases,
    committedTransfers,
    committedPurchases,
    contextKey,
    workflowNotice,
    setWorkflowNotice,
    switchScenarioPreset,
    resetWorkspace,
    applyScenarioPatch,
    handleRecalculateTransfer,
    handleRecalculatePurchase,
    handleTransferAction,
    handlePurchaseAction,
  } = useWorkspace();

  const [activeTab, setActiveTab] = useState<NavTab>("command");
  const [darkMode, setDarkMode] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [highContrast, setHighContrast] = useState(false);
  const [largeText, setLargeText] = useState(false);
  const [readableFont, setReadableFont] = useState(false);
  const [showAssistant, setShowAssistant] = useState(true);
  const [selectedPair, setSelectedPair] = useState<{ facilityId: string; productId: string } | null>({
    facilityId: "FAC-A",
    productId: "MED-X",
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [facilityFilter, setFacilityFilter] = useState<string>("ALL");

  const [draftMultiplier, setDraftMultiplier] = useState(1);
  const [draftDelay, setDraftDelay] = useState(0);
  const [draftClosedRoute, setDraftClosedRoute] = useState<string>("");
  const [draftBudgetRupees, setDraftBudgetRupees] = useState(250000);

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
      if (localStorage.getItem("mediradar:high_contrast") === "true") {
        setHighContrast(true);
        document.documentElement.classList.add("high-contrast");
      }
      if (localStorage.getItem("mediradar:text_size") === "large") {
        setLargeText(true);
        document.documentElement.classList.add("text-large");
      }
      if (localStorage.getItem("mediradar:readable_font") === "true") {
        setReadableFont(true);
        document.documentElement.classList.add("readable-font");
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    setDraftMultiplier(spec.demandMultiplier);
    setDraftDelay(spec.supplierDelayDays);
    setDraftClosedRoute(spec.closedRouteIds[0] ?? "");
    setDraftBudgetRupees(Math.round(spec.budgetLimitPaise / 100));
  }, [spec]);

  function handlePresetSwitch(scenarioId: ScenarioSpec["scenarioId"]) {
    switchScenarioPreset(scenarioId);
    setFacilityFilter("ALL");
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
    try {
      localStorage.setItem("mediradar:theme", next ? "dark" : "light");
    } catch {
      // Ignore storage errors
    }
  }

  function toggleReducedMotion() {
    const next = !reducedMotion;
    setReducedMotion(next);
    document.documentElement.classList.toggle("reduced-motion", next);
    try {
      localStorage.setItem("mediradar:reduced_motion", String(next));
    } catch {
      // Ignore storage errors
    }
  }

  function toggleHighContrast() {
    const next = !highContrast;
    setHighContrast(next);
    document.documentElement.classList.toggle("high-contrast", next);
    try {
      localStorage.setItem("mediradar:high_contrast", String(next));
    } catch {
      // Ignore storage errors
    }
  }

  function toggleLargeText() {
    const next = !largeText;
    setLargeText(next);
    document.documentElement.classList.toggle("text-large", next);
    try {
      localStorage.setItem("mediradar:text_size", next ? "large" : "default");
    } catch {
      // Ignore storage errors
    }
  }

  function toggleReadableFont() {
    const next = !readableFont;
    setReadableFont(next);
    document.documentElement.classList.toggle("readable-font", next);
    try {
      localStorage.setItem("mediradar:readable_font", String(next));
    } catch {
      // Ignore storage errors
    }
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

  const navItems: Array<{
    id: NavTab;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "command", label: "Command Center", Icon: Activity },
    { id: "inventory", label: "Inventory & Detail", Icon: Package },
    { id: "workbench", label: "Action Workbench", Icon: ArrowRightLeft },
    { id: "scenario", label: "Scenario Lab", Icon: FlaskConical },
    { id: "trust", label: "Trust & Evidence", Icon: ClipboardList },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] lg:flex">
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
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-semibold transition-colors duration-150 ${
                  active
                    ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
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
                onClick={() => handlePresetSwitch(id)}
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

      <div className="flex min-w-0 flex-1 flex-col">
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
                As-of{" "}
                <strong className="font-mono-tabular text-[var(--text-primary)]">
                  {analysis.ledger.asOfDate}
                </strong>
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
                aria-expanded={showAssistant}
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
                aria-pressed={reducedMotion}
                onClick={toggleReducedMotion}
                title="Toggle reduced motion"
                className={`rounded border px-2 py-1 text-xs ${
                  reducedMotion
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)]"
                }`}
              >
                Reduced Motion
              </button>

              <button
                type="button"
                aria-pressed={highContrast}
                onClick={toggleHighContrast}
                className={`rounded border px-2 py-1 text-xs ${
                  highContrast
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)]"
                }`}
              >
                High Contrast
              </button>

              <button
                type="button"
                aria-pressed={largeText}
                onClick={toggleLargeText}
                className={`rounded border px-2 py-1 text-xs ${
                  largeText
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)]"
                }`}
              >
                Large Text
              </button>

              <button
                type="button"
                aria-pressed={readableFont}
                onClick={toggleReadableFont}
                title="Increases letter and word spacing for readability"
                className={`rounded border px-2 py-1 text-xs ${
                  readableFont
                    ? "border-[var(--brand-teal)] bg-[var(--bg-subtle)] text-[var(--brand-teal)]"
                    : "border-[var(--border-default)]"
                }`}
              >
                Wide Spacing
              </button>

              <button
                type="button"
                onClick={resetWorkspace}
                aria-label="Reset workspace"
                className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] px-2 py-1 text-xs hover:border-[var(--status-crit)]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5 lg:hidden">
            {navItems.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${
                  activeTab === id
                    ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
            <select
              aria-label="Scenario preset"
              value={spec.scenarioId}
              onChange={(e) => handlePresetSwitch(e.target.value as ScenarioSpec["scenarioId"])}
              className="ml-auto rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-xs"
            >
              <option value="challenge_example">Challenge (3×3)</option>
              <option value="infeasible_case">Infeasible Case</option>
              <option value="district_network">District (9×18)</option>
            </select>
          </div>
        </header>

        <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 xl:flex-row">
          <main id="main-content" className="min-w-0 flex-1 space-y-4">
            {workflowNotice && (
              <div
                role="status"
                aria-live="polite"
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

            {activeTab === "command" && (
              <CommandCenterScreen
                analysis={analysis}
                activeTransfers={activeTransfers}
                facilityMap={facilityMap}
                productMap={productMap}
                activeDetail={activeDetail}
                selectedFacilityId={selectedPair?.facilityId ?? null}
                onSelectPair={(facilityId, productId) => setSelectedPair({ facilityId, productId })}
                onOpenInventory={() => setActiveTab("inventory")}
                onOpenWorkbench={() => setActiveTab("workbench")}
              />
            )}

            {activeTab === "inventory" && (
              <InventoryDetailScreen
                analysis={analysis}
                filteredRisks={filteredRisks}
                facilityMap={facilityMap}
                productMap={productMap}
                activeDetail={activeDetail}
                searchQuery={searchQuery}
                facilityFilter={facilityFilter}
                onSearchChange={setSearchQuery}
                onFacilityFilterChange={setFacilityFilter}
                onSelectPair={(facilityId, productId) => setSelectedPair({ facilityId, productId })}
              />
            )}

            {activeTab === "workbench" && (
              <ActionWorkbenchScreen
                analysis={analysis}
                role={role}
                activeTransfers={activeTransfers}
                completedTransfers={completedTransfers}
                activePurchases={activePurchases}
                completedPurchases={completedPurchases}
                facilityMap={facilityMap}
                productMap={productMap}
                onTransferAction={handleTransferAction}
                onPurchaseAction={handlePurchaseAction}
                onRecalculateTransfer={handleRecalculateTransfer}
                onRecalculatePurchase={handleRecalculatePurchase}
              />
            )}

            {activeTab === "scenario" && (
              <ScenarioLabScreen
                spec={spec}
                analysis={analysis}
                customLedger={customLedger}
                draftMultiplier={draftMultiplier}
                draftDelay={draftDelay}
                draftClosedRoute={draftClosedRoute}
                draftBudgetRupees={draftBudgetRupees}
                onDraftMultiplierChange={setDraftMultiplier}
                onDraftDelayChange={setDraftDelay}
                onDraftClosedRouteChange={setDraftClosedRoute}
                onDraftBudgetRupeesChange={setDraftBudgetRupees}
                onApplyScenario={(patch) =>
                  applyScenarioPatch(patch, "Scenario parameters applied; pending proposals recalculated.")
                }
              />
            )}

            {activeTab === "trust" && (
              <TrustEvidenceScreen initialEvalReport={initialEvalReport} />
            )}
          </main>

          {showAssistant && (
            <aside
              aria-label="AI Decision Intelligence panel"
              className="no-print w-full shrink-0 xl:w-96"
            >
              <AiAssistantPanel
                spec={spec}
                ledger={analysis.ledger}
                committedTransfers={committedTransfers}
                committedPurchases={committedPurchases}
                contextKey={contextKey}
                onApplyScenarioPatch={(patch, expectedContextKey) => {
                  if (expectedContextKey !== contextKey) {
                    setWorkflowNotice({
                      type: "err",
                      text: "Ignored stale scenario preview generated for an earlier workspace state.",
                    });
                    return;
                  }
                  applyScenarioPatch(patch, "Applied assistant scenario preview to Scenario Lab.");
                  setActiveTab("scenario");
                }}
              />
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
