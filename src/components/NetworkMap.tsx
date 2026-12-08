"use client";

import React, { useState } from "react";
import { Table as TableIcon } from "lucide-react";
import type { Facility, RiskResult, Route, TransferProposal } from "@/types/domain";

interface NetworkMapProps {
  facilities: Facility[];
  routes: Route[];
  risks: RiskResult[];
  transfers: TransferProposal[];
  selectedFacilityId: string | null;
  onSelectFacility: (facilityId: string) => void;
}

/** Schematic SVG network topology with interactive facility selection and route table equivalent. */
export function NetworkMap({
  facilities,
  routes,
  risks,
  transfers,
  selectedFacilityId,
  onSelectFacility,
}: NetworkMapProps) {
  const [showTable, setShowTable] = useState(false);

  const facMap = new Map(facilities.map((f) => [f.id, f]));

  const hasCriticalAt = (facId: string) =>
    risks.some((r) => r.facilityId === facId && r.riskTier === "critical");
  const hasHighAt = (facId: string) =>
    risks.some((r) => r.facilityId === facId && r.riskTier === "high");

  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Schematic District Network</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Synthetic facility topology, active/closed routes, and planned transfer corridors.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowTable((s) => !s)}
          className="inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand-teal)]"
        >
          <TableIcon className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{showTable ? "Map View" : "Route Table"}</span>
        </button>
      </div>

      {!showTable ? (
        <div className="mt-3">
          <svg
            viewBox="0 0 400 220"
            role="group"
            aria-label="Schematic healthcare supply network map"
            className="h-auto w-full rounded border border-[var(--border-default)] bg-[var(--bg-canvas)]"
          >
            {/* Routes */}
            {routes.map((rt) => {
              const from = facMap.get(rt.fromFacilityId);
              const to = facMap.get(rt.toFacilityId);
              if (!from || !to) return null;
              const isPlanned = transfers.some((t) => t.routeId === rt.id);
              const x1 = 24 + (from.coordinates.x / 100) * 352;
              const y1 = 20 + (from.coordinates.y / 100) * 180;
              const x2 = 24 + (to.coordinates.x / 100) * 352;
              const y2 = 20 + (to.coordinates.y / 100) * 180;

              return (
                <line
                  key={rt.id}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={
                    !rt.active
                      ? "var(--status-crit)"
                      : isPlanned
                        ? "var(--brand-teal)"
                        : "var(--border-default)"
                  }
                  strokeWidth={isPlanned ? 2.6 : 1.2}
                  strokeDasharray={!rt.active ? "4 3" : undefined}
                >
                  <title>
                    {rt.id}: {rt.fromFacilityId} → {rt.toFacilityId} ({rt.travelTimeHours}h,{" "}
                    {rt.active ? "Active" : "Closed"})
                  </title>
                </line>
              );
            })}

            {/* Facilities */}
            {facilities.map((fac) => {
              const cx = 24 + (fac.coordinates.x / 100) * 352;
              const cy = 20 + (fac.coordinates.y / 100) * 180;
              const crit = hasCriticalAt(fac.id);
              const high = hasHighAt(fac.id);
              const fill = crit
                ? "var(--status-crit)"
                : high
                  ? "var(--status-warn)"
                  : "var(--brand-teal)";
              const isSelected = selectedFacilityId === fac.id;

              return (
                <g
                  key={fac.id}
                  onClick={() => onSelectFacility(fac.id)}
                  className="cursor-pointer"
                  role="button"
                  tabIndex={0}
                  aria-label={`Select ${fac.name}`}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectFacility(fac.id);
                    }
                  }}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={fac.facilityType === "district_store" ? 10 : 7.5}
                    fill={fill}
                    stroke={isSelected ? "var(--text-primary)" : "var(--bg-surface)"}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                  />
                  <text
                    x={cx}
                    y={cy + 18}
                    textAnchor="middle"
                    fontSize="9"
                    fontWeight="600"
                    fill="var(--text-primary)"
                  >
                    {fac.id.replace("FAC-", "")}
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-crit)]" /> Critical shortage
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-warn)]" /> High risk
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--brand-teal)]" /> Covered / Planned route
            </span>
          </div>
        </div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label="Schematic route capacity table"
          className="mt-3 max-h-56 overflow-auto rounded border border-[var(--border-default)]"
        >
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-2.5 py-1.5">Route</th>
                <th className="px-2.5 py-1.5">From → To</th>
                <th className="px-2.5 py-1.5">Time</th>
                <th className="px-2.5 py-1.5">Cold Chain</th>
                <th className="px-2.5 py-1.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)]">
              {routes.map((r) => (
                <tr key={r.id}>
                  <td className="px-2.5 py-1 font-mono-tabular">{r.id}</td>
                  <td className="px-2.5 py-1">
                    {r.fromFacilityId} → {r.toFacilityId}
                  </td>
                  <td className="px-2.5 py-1 font-mono-tabular">{r.travelTimeHours}h</td>
                  <td className="px-2.5 py-1">{r.coldChainCapable ? "Yes (2–8°C)" : "Ambient only"}</td>
                  <td className="px-2.5 py-1">
                    {r.active ? "Active" : `Closed (${r.blockedReason ?? "Blocked"})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
