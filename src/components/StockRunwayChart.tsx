"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronUp, Table as TableIcon } from "lucide-react";
import type {
  Batch,
  ForecastResult,
  Product,
  RiskResult,
  SupplierOrder,
} from "@/types/domain";
import { diffDays } from "@/lib/inventory/date";

interface StockRunwayChartProps {
  facilityName: string;
  product: Product;
  forecast: ForecastResult;
  risk: RiskResult;
  batches: Batch[];
  supplierOrders: SupplierOrder[];
}

/** Reusable stock runway SVG chart with P10-P90 uncertainty band, arrival/expiry markers, and table toggle. */
export function StockRunwayChart({
  facilityName,
  product,
  forecast,
  risk,
  batches,
  supplierOrders,
}: StockRunwayChartProps) {
  const [showTable, setShowTable] = useState(false);
  const [showTech, setShowTech] = useState(false);

  const horizon = forecast.points.slice(0, 21);
  if (horizon.length === 0) return null;

  // Compute projected stock trajectory (P50, P10-optimistic, P90-pessimistic)
  const trajectory = horizon.map((pt, idx) => {
    const dayOffset = idx + 1;
    const arrivals = supplierOrders
      .filter(
        (o) =>
          o.facilityId === risk.facilityId &&
          o.productId === product.id &&
          (o.status === "placed" || o.status === "in_transit") &&
          diffDays(risk.asOfDate, o.expectedArrivalDate) <= dayOffset
      )
      .reduce((s, o) => s + o.quantity, 0);

    const expiries = batches
      .filter(
        (b) =>
          b.facilityId === risk.facilityId &&
          b.productId === product.id &&
          b.status === "available" &&
          diffDays(risk.asOfDate, b.expiryDate) <= dayOffset
      )
      .reduce((s, b) => s + b.quantity, 0);

    const cumMean = horizon
      .slice(0, dayOffset)
      .reduce((s, p) => s + p.mean, 0);
    const cumP90 = horizon
      .slice(0, dayOffset)
      .reduce((s, p) => s + p.p90, 0);
    const cumP10 = horizon
      .slice(0, dayOffset)
      .reduce((s, p) => s + p.p10, 0);

    const stockMean = Math.max(0, risk.availableToPromiseUnits + arrivals - expiries - cumMean);
    const stockLow = Math.max(0, risk.availableToPromiseUnits + arrivals - expiries - cumP90);
    const stockHigh = Math.max(0, risk.availableToPromiseUnits + arrivals - expiries - cumP10);

    const hasArrival = supplierOrders.some(
      (o) =>
        o.facilityId === risk.facilityId &&
        o.productId === product.id &&
        (o.status === "placed" || o.status === "in_transit") &&
        o.expectedArrivalDate === pt.date
    );
    const hasExpiry = batches.some(
      (b) =>
        b.facilityId === risk.facilityId &&
        b.productId === product.id &&
        b.status === "available" &&
        b.expiryDate === pt.date
    );

    return {
      date: pt.date,
      dayOffset,
      stockMean: Number(stockMean.toFixed(1)),
      stockLow: Number(stockLow.toFixed(1)),
      stockHigh: Number(stockHigh.toFixed(1)),
      hasArrival,
      hasExpiry,
    };
  });

  const maxStock = Math.max(
    10,
    risk.availableToPromiseUnits,
    ...trajectory.map((t) => t.stockHigh)
  );

  const width = 560;
  const height = 190;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xFor = (i: number) =>
    padL + (i / Math.max(1, trajectory.length - 1)) * plotW;
  const yFor = (val: number) =>
    padT + plotH - (Math.min(maxStock, Math.max(0, val)) / maxStock) * plotH;

  const meanPath = trajectory
    .map((t, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(t.stockMean).toFixed(1)}`)
    .join(" ");

  const bandPoints = [
    ...trajectory.map((t, i) => `${xFor(i).toFixed(1)},${yFor(t.stockHigh).toFixed(1)}`),
    ...trajectory
      .slice()
      .reverse()
      .map((t, revIdx) => {
        const i = trajectory.length - 1 - revIdx;
        return `${xFor(i).toFixed(1)},${yFor(t.stockLow).toFixed(1)}`;
      }),
  ].join(" ");

  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            Stock Runway — {facilityName} / {product.genericName}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Projected available-to-promise {product.baseUnit} over {horizon.length} days from{" "}
            <span className="font-mono-tabular">{risk.asOfDate}</span>. Shaded band shows simulated
            P10–P90 demand range.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowTable((s) => !s)}
          className="inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand-teal)]"
        >
          <TableIcon className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{showTable ? "Chart View" : "Table Equivalent"}</span>
        </button>
      </div>

      {!showTable ? (
        <div className="mt-3">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`Stock runway chart for ${product.genericName} at ${facilityName}`}
            className="h-auto w-full"
          >
            {/* Grid lines */}
            {[0, 0.5, 1].map((frac) => {
              const y = padT + plotH * (1 - frac);
              const val = Math.round(maxStock * frac);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={width - padR}
                    y2={y}
                    stroke="var(--border-default)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padL - 6}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--text-secondary)"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {/* Uncertainty band */}
            <polygon points={bandPoints} fill="var(--brand-teal)" fillOpacity="0.16" />

            {/* Mean trajectory */}
            <path
              d={meanPath}
              fill="none"
              stroke="var(--brand-teal)"
              strokeWidth="2.2"
            />

            {/* Arrival and Expiry markers */}
            {trajectory.map((t, i) => {
              const cx = xFor(i);
              const cy = yFor(t.stockMean);
              return (
                <g key={t.date}>
                  {t.hasArrival && (
                    <polygon
                      points={`${cx},${cy - 8} ${cx + 5},${cy - 3} ${cx},${cy + 2} ${cx - 5},${cy - 3}`}
                      fill="var(--status-ok)"
                    >
                      <title>Expected Arrival on {t.date}</title>
                    </polygon>
                  )}
                  {t.hasExpiry && (
                    <polygon
                      points={`${cx},${cy - 8} ${cx + 5},${cy + 2} ${cx - 5},${cy + 2}`}
                      fill="var(--status-warn)"
                    >
                      <title>Batch Expiry on {t.date}</title>
                    </polygon>
                  )}
                </g>
              );
            })}

            {/* X axis labels */}
            {[0, Math.floor((trajectory.length - 1) / 2), trajectory.length - 1].map((idx) => {
              const pt = trajectory[idx];
              if (!pt) return null;
              return (
                <text
                  key={pt.date}
                  x={xFor(idx)}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--text-secondary)"
                >
                  {pt.date.slice(5)}
                </text>
              );
            })}
          </svg>

          <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-[var(--brand-teal)]" /> Expected stock ({product.baseUnit})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[var(--brand-teal)] opacity-25" /> P10–P90 range
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rotate-45 bg-[var(--status-ok)]" /> Arrival
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 bg-[var(--status-warn)]" /> Expiry marker
            </span>
          </div>
        </div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label="Stock runway forecast table"
          className="mt-3 max-h-56 overflow-auto rounded border border-[var(--border-default)]"
        >
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-2.5 py-1.5">Date</th>
                <th className="px-2.5 py-1.5">Projected Mean</th>
                <th className="px-2.5 py-1.5">P10–P90 Range</th>
                <th className="px-2.5 py-1.5">Events</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)]">
              {trajectory.map((t) => (
                <tr key={t.date}>
                  <td className="px-2.5 py-1 font-mono-tabular">{t.date}</td>
                  <td className="px-2.5 py-1 font-mono-tabular">
                    {t.stockMean} {product.baseUnit}
                  </td>
                  <td className="px-2.5 py-1 font-mono-tabular">
                    {t.stockLow} – {t.stockHigh}
                  </td>
                  <td className="px-2.5 py-1">
                    {t.hasArrival ? "Arrival " : ""}
                    {t.hasExpiry ? "Expiry" : ""}
                    {!t.hasArrival && !t.hasExpiry ? "—" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Plain-language interpretation + expandable Why this estimate */}
      <div className="mt-3 rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] p-2.5 text-xs">
        <p className="font-medium text-[var(--text-primary)]">
          {risk.firstUnmetDemandDateP50
            ? `Projected unmet demand could begin around ${risk.firstUnmetDemandDateP50} (median path), with ${(risk.probUnmetWithinLeadTime * 100).toFixed(0)}% probability within ${product.defaultLeadTimeDays}-day lead time.`
            : `No shortage projected on median path within ${risk.horizonDays}-day horizon (${(risk.probUnmetWithinHorizon * 100).toFixed(0)}% tail risk).`}
        </p>

        <button
          type="button"
          aria-expanded={showTech}
          aria-controls={`why-estimate-${risk.facilityId}-${product.id}`}
          onClick={() => setShowTech((s) => !s)}
          className="mt-1.5 inline-flex items-center gap-1 text-[var(--brand-teal)] font-medium hover:underline"
        >
          <span>Why this estimate?</span>
          {showTech ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showTech && (
          <div
            id={`why-estimate-${risk.facilityId}-${product.id}`}
            className="mt-2 space-y-1 border-t border-[var(--border-default)] pt-2 text-[var(--text-secondary)]"
          >
            <p>
              Method: <span className="font-mono-tabular">{forecast.method}</span> (v
              {forecast.methodVersion}), Regime:{" "}
              <span className="font-mono-tabular">{forecast.demandRegime}</span>, Training window:{" "}
              <span className="font-mono-tabular">{forecast.trainingWindowDays}</span> valid days,
              Mean demand:{" "}
              <span className="font-mono-tabular">
                {forecast.meanDailyDemand} {product.baseUnit}/day
              </span>
              .
            </p>
            <p>{forecast.uncertaintyRangeLabel}</p>
            {forecast.dataQualityFlags.length > 0 && (
              <ul className="list-disc pl-4 text-[var(--status-warn)]">
                {forecast.dataQualityFlags.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
