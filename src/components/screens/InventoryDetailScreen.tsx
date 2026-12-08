"use client";

import React from "react";
import type { Facility, ForecastResult, Product, RiskResult } from "@/types/domain";
import type { EngineAnalysisResult } from "@/lib/planning/engine";
import { RiskBadge } from "@/components/RiskBadge";
import { StockRunwayChart } from "@/components/StockRunwayChart";

interface InventoryDetailScreenProps {
  analysis: EngineAnalysisResult;
  filteredRisks: RiskResult[];
  facilityMap: Map<string, Facility>;
  productMap: Map<string, Product>;
  activeDetail: {
    risk: RiskResult;
    forecast: ForecastResult;
    fac: Facility;
    prod: Product;
  } | null;
  searchQuery: string;
  facilityFilter: string;
  onSearchChange: (value: string) => void;
  onFacilityFilterChange: (value: string) => void;
  onSelectPair: (facilityId: string, productId: string) => void;
}

/** Searchable inventory, batch risk ledger, stock runway chart, and data-quality quarantine log. */
export function InventoryDetailScreen({
  analysis,
  filteredRisks,
  facilityMap,
  productMap,
  activeDetail,
  searchQuery,
  facilityFilter,
  onSearchChange,
  onFacilityFilterChange,
  onSelectPair,
}: InventoryDetailScreenProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">Inventory &amp; Batch Detail</h1>
        <div className="flex flex-wrap gap-2">
          <input
            type="search"
            aria-label="Filter inventory"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search facility or medicine..."
            className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
          />
          <select
            aria-label="Filter by facility"
            value={facilityFilter}
            onChange={(e) => onFacilityFilterChange(e.target.value)}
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
        <div
          tabIndex={0}
          role="region"
          aria-label="Facility-product risk and stock ledger table"
          className="mt-3 max-h-80 overflow-auto"
        >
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
                    onClick={() => onSelectPair(r.facilityId, r.productId)}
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
          <div
            tabIndex={0}
            role="region"
            aria-label="Data quality and quarantine log table"
            className="mt-2 overflow-x-auto"
          >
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
  );
}
