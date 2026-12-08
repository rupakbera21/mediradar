"use client";

import React from "react";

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
  intermittentBaselineComparison?: {
    observations: number;
    crostonSbaMae: number;
    crostonSbaWape: number | null;
    movingAverage14dMae: number;
    movingAverage14dWape: number | null;
    seasonalNaiveMae: number;
    seasonalNaiveWape: number | null;
  };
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

interface TrustEvidenceScreenProps {
  initialEvalReport: EvalSummaryReport | null;
}

/** Methodology, domain guardrails, and offline synthetic evaluation results view. */
export function TrustEvidenceScreen({ initialEvalReport }: TrustEvidenceScreenProps) {
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Methodology, Boundaries &amp; Synthetic Evaluation
        </h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Transparent assumptions, conservation invariants, and offline synthetic evaluation metrics.
        </p>
      </div>

      <div className="space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs">
        <h2 className="text-sm font-semibold">Domain &amp; AI Guardrails</h2>
        <ul className="list-disc space-y-1 pl-4 text-[var(--text-secondary)]">
          <li>
            All quantities, facilities, routes, and priority classes are synthetic. MediRadar does
            not connect to real hospitals or place real orders.
          </li>
          <li>
            Physical stock conservation holds across opening balances, external receipts,
            dispensing, transfers, in-transit shipments, and expiry write-offs.
          </li>
          <li>
            Forecasts fit strictly on observations at or before the selected{" "}
            <span className="font-mono-tabular">asOfDate</span>. Uncertainty bands show simulated
            dispersion, not clinical guarantees.
          </li>
          <li>
            The AI assistant uses read-only typed tools and cannot approve, dispatch, receive, or
            place orders.
          </li>
        </ul>
      </div>

      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs">
        <h2 className="text-sm font-semibold">Offline Synthetic Evaluation Results</h2>
        {!initialEvalReport ? (
          <p className="mt-2 text-[var(--text-secondary)]">
            Not evaluated yet. Run <code className="font-mono-tabular">npm run eval</code> to
            generate <code className="font-mono-tabular">evals/results.json</code>.
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            <p className="text-[var(--text-secondary)]">
              Evaluated at{" "}
              <span className="font-mono-tabular">{initialEvalReport.generatedAt}</span> · Engine v
              {initialEvalReport.engineVersion} ·{" "}
              <span className="font-mono-tabular">{initialEvalReport.seedsCount}</span> paired seeds
            </p>

            <div
              tabIndex={0}
              role="region"
              aria-label="Forecast backtest evaluation table"
              className="overflow-x-auto"
            >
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
                        {row.wape !== null
                          ? `${(row.wape * 100).toFixed(1)}%`
                          : "Undefined (0 demand)"}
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

            {initialEvalReport.intermittentBaselineComparison && (
              <div className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-[var(--text-secondary)]">
                <strong className="text-[var(--text-primary)]">
                  Intermittent Baseline Comparison (
                  {initialEvalReport.intermittentBaselineComparison.observations} obs):
                </strong>{" "}
                Croston-SBA MAE {initialEvalReport.intermittentBaselineComparison.crostonSbaMae} (
                {((initialEvalReport.intermittentBaselineComparison.crostonSbaWape ?? 0) * 100).toFixed(1)}%
                WAPE) vs. 14d Moving Avg MAE{" "}
                {initialEvalReport.intermittentBaselineComparison.movingAverage14dMae} vs. Seasonal
                Naive MAE {initialEvalReport.intermittentBaselineComparison.seasonalNaiveMae}.
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3">
                <div className="font-semibold">Independent Facility Replenishment</div>
                <div className="mt-1 font-mono-tabular text-[var(--text-secondary)]">
                  Mean unmet:{" "}
                  {initialEvalReport.networkPolicyComparison.independentUnmetUnitsMean} units ·
                  Expired: {initialEvalReport.networkPolicyComparison.independentExpiredUnitsMean}{" "}
                  units · Fill rate:{" "}
                  {(initialEvalReport.networkPolicyComparison.independentFillRate * 100).toFixed(1)}
                  %
                </div>
              </div>
              <div className="rounded border border-[var(--brand-teal)] bg-[var(--bg-canvas)] p-3">
                <div className="font-semibold text-[var(--brand-teal)]">
                  Coordinated Redistribution Enabled
                </div>
                <div className="mt-1 font-mono-tabular text-[var(--text-secondary)]">
                  Mean unmet:{" "}
                  {initialEvalReport.networkPolicyComparison.coordinatedUnmetUnitsMean} units ·
                  Expired: {initialEvalReport.networkPolicyComparison.coordinatedExpiredUnitsMean}{" "}
                  units · Fill rate:{" "}
                  {(initialEvalReport.networkPolicyComparison.coordinatedFillRate * 100).toFixed(1)}
                  %
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
