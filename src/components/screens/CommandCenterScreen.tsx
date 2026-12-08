"use client";

import React from "react";
import type { Facility, ForecastResult, Product, RiskResult, TransferProposal } from "@/types/domain";
import { formatInrFromPaise } from "@/lib/inventory/date";
import { getFacilityProductStockSummary } from "@/lib/inventory/ledger";
import type { EngineAnalysisResult } from "@/lib/planning/engine";
import { NetworkMap } from "@/components/NetworkMap";
import { RiskBadge } from "@/components/RiskBadge";
import { StockRunwayChart } from "@/components/StockRunwayChart";

interface CommandCenterScreenProps {
  analysis: EngineAnalysisResult;
  activeTransfers: TransferProposal[];
  facilityMap: Map<string, Facility>;
  productMap: Map<string, Product>;
  activeDetail: {
    risk: RiskResult;
    forecast: ForecastResult;
    fac: Facility;
    prod: Product;
  } | null;
  selectedFacilityId: string | null;
  onSelectPair: (facilityId: string, productId: string) => void;
  onOpenInventory: () => void;
  onOpenWorkbench: () => void;
}

/** Command Center screen prioritizing ranked shortage/expiry actions and the 3x3 challenge matrix. */
export function CommandCenterScreen({
  analysis,
  activeTransfers,
  facilityMap,
  productMap,
  activeDetail,
  selectedFacilityId,
  onSelectPair,
  onOpenInventory,
  onOpenWorkbench,
}: CommandCenterScreenProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Command Center</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Ranked shortage &amp; expiry action queue across the simulated network.
          </p>
        </div>
      </div>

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
          <div className="text-xs text-[var(--text-secondary)]">Active / Draft Transfers</div>
          <div className="mt-1 font-mono-tabular text-xl font-semibold">
            {activeTransfers.length}
            <span className="ml-1.5 text-xs font-normal text-[var(--text-secondary)]">
              ({analysis.blockedNeeds.length} blocked)
            </span>
          </div>
        </div>
      </div>

      {(analysis.spec.scenarioId === "challenge_example" ||
        analysis.spec.scenarioId === "infeasible_case") && (
        <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
          <div>
            <h2 className="text-sm font-semibold">
              Challenge Network Stock Matrix (Usable On-Hand)
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Reproduced from the canonical ledger as of{" "}
              <span className="font-mono-tabular">{analysis.ledger.asOfDate}</span>.
            </p>
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label="Challenge network stock matrix table"
            className="mt-3 overflow-x-auto"
          >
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
                      const s = getFacilityProductStockSummary(analysis.ledger, f.id, p.id);
                      return (
                        <td key={f.id} className="px-3 py-2 font-mono-tabular">
                          {s.usableOnHand}
                          {s.reservedUnits > 0 && (
                            <span className="ml-1 text-[var(--brand-teal)]">
                              ({s.reservedUnits} res.)
                            </span>
                          )}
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

      <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
        <h2 className="text-sm font-semibold">What Needs Action Today</h2>
        <div
          tabIndex={0}
          role="region"
          aria-label="What needs action today table"
          className="mt-3 overflow-x-auto"
        >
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
                const hasTransfer = activeTransfers.some(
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
                          onSelectPair(r.facilityId, r.productId);
                          onOpenInventory();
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
                          onClick={onOpenWorkbench}
                          className="font-medium text-[var(--brand-teal)] hover:underline"
                        >
                          Review Transfer
                        </button>
                      ) : isBlocked ? (
                        <button
                          type="button"
                          onClick={onOpenWorkbench}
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

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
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
          transfers={activeTransfers}
          selectedFacilityId={selectedFacilityId}
          onSelectFacility={(facId) => {
            const firstRisk = analysis.risks.find((r) => r.facilityId === facId);
            if (firstRisk) {
              onSelectPair(facId, firstRisk.productId);
            }
          }}
        />
      </div>
    </div>
  );
}
