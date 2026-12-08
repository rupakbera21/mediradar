"use client";

import React, { useMemo } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { ScenarioSpec } from "@/types/domain";
import { formatInrFromPaise } from "@/lib/inventory/date";
import type { LedgerState } from "@/lib/inventory/ledger";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";

interface ScenarioLabScreenProps {
  spec: ScenarioSpec;
  analysis: EngineAnalysisResult;
  customLedger?: LedgerState;
  draftMultiplier: number;
  draftDelay: number;
  draftClosedRoute: string;
  draftBudgetRupees: number;
  onDraftMultiplierChange: (val: number) => void;
  onDraftDelayChange: (val: number) => void;
  onDraftClosedRouteChange: (val: string) => void;
  onDraftBudgetRupeesChange: (val: number) => void;
  onApplyScenario: (patch: Partial<ScenarioSpec>) => void;
}

/** Bounded counterfactual Scenario Lab comparing baseline vs preview metrics on the active workspace ledger. */
export function ScenarioLabScreen({
  spec,
  analysis,
  customLedger,
  draftMultiplier,
  draftDelay,
  draftClosedRoute,
  draftBudgetRupees,
  onDraftMultiplierChange,
  onDraftDelayChange,
  onDraftClosedRouteChange,
  onDraftBudgetRupeesChange,
  onApplyScenario,
}: ScenarioLabScreenProps) {
  // Always evaluate counterfactual against the current workspace ledger (customLedger)
  const counterfactualPreview = useMemo(() => {
    return runSupplyAnalysis(
      {
        ...spec,
        demandMultiplier: draftMultiplier,
        supplierDelayDays: draftDelay,
        closedRouteIds: draftClosedRoute ? [draftClosedRoute] : [],
        budgetLimitPaise: Math.max(0, Math.round(draftBudgetRupees * 100)),
      },
      customLedger
    );
  }, [customLedger, draftBudgetRupees, draftClosedRoute, draftDelay, draftMultiplier, spec]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Scenario Lab</h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Bounded counterfactual controls evaluated on the current workspace ledger and shared random
          paths (seed <span className="font-mono-tabular">{spec.seed}</span>).
        </p>
      </div>

      <div className="grid gap-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 sm:grid-cols-2">
        <div>
          <label htmlFor="sc-multiplier" className="flex justify-between text-xs font-medium">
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
            onChange={(e) => onDraftMultiplierChange(Number(e.target.value))}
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
            onChange={(e) => onDraftDelayChange(Number(e.target.value))}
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
            onChange={(e) => onDraftClosedRouteChange(e.target.value)}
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
            onChange={(e) => onDraftBudgetRupeesChange(Number(e.target.value))}
            className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-tabular text-xs"
          />
        </div>

        <div className="flex items-center gap-2 sm:col-span-2">
          <button
            type="button"
            onClick={() =>
              onApplyScenario({
                demandMultiplier: draftMultiplier,
                supplierDelayDays: draftDelay,
                closedRouteIds: draftClosedRoute ? [draftClosedRoute] : [],
                budgetLimitPaise: Math.max(0, Math.round(draftBudgetRupees * 100)),
              })
            }
            className="inline-flex items-center gap-1.5 rounded bg-[var(--btn-primary-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Apply Scenario</span>
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
        <h2 className="text-sm font-semibold">Current Baseline vs. Counterfactual Preview</h2>
        <div
          tabIndex={0}
          role="region"
          aria-label="Baseline versus counterfactual comparison table"
          className="mt-3 overflow-x-auto"
        >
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
                  {counterfactualPreview.summary.criticalCount} /{" "}
                  {counterfactualPreview.summary.highRiskCount}
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-sans">Expected Unmet Units</td>
                <td className="px-3 py-2">{analysis.summary.totalExpectedUnmetUnits}</td>
                <td className="px-3 py-2">
                  {counterfactualPreview.summary.totalExpectedUnmetUnits}
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-sans">Feasible Transfers</td>
                <td className="px-3 py-2">{analysis.transferProposals.length}</td>
                <td className="px-3 py-2">{counterfactualPreview.transferProposals.length}</td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-sans">Estimated Procurement</td>
                <td className="px-3 py-2">
                  {formatInrFromPaise(analysis.summary.totalProcurementCostPaise)}
                </td>
                <td className="px-3 py-2">
                  {formatInrFromPaise(counterfactualPreview.summary.totalProcurementCostPaise)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
