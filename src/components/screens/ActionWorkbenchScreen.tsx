"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, Printer, ShieldAlert } from "lucide-react";
import type {
  DemoRole,
  Facility,
  Product,
  PurchaseProposal,
  TransferProposal,
} from "@/types/domain";
import { formatInrFromPaise } from "@/lib/inventory/date";
import { canRolePerformAction } from "@/lib/inventory/workflow";
import type { EngineAnalysisResult } from "@/lib/planning/engine";
import { BrandLogo } from "@/components/BrandLogo";

interface ActionWorkbenchScreenProps {
  analysis: EngineAnalysisResult;
  role: DemoRole;
  activeTransfers: TransferProposal[];
  completedTransfers: TransferProposal[];
  activePurchases: PurchaseProposal[];
  completedPurchases: PurchaseProposal[];
  facilityMap: Map<string, Facility>;
  productMap: Map<string, Product>;
  onTransferAction: (
    proposal: TransferProposal,
    action:
      | "approve_transfer"
      | "reject_transfer"
      | "dispatch_transfer"
      | "receive_transfer"
      | "cancel_transfer"
  ) => void;
  onPurchaseAction: (
    purchase: PurchaseProposal,
    action:
      | "approve_purchase"
      | "place_purchase"
      | "receive_purchase"
      | "reject_purchase"
      | "cancel_purchase"
  ) => void;
  onRecalculateTransfer: (proposal: TransferProposal) => void;
  onRecalculatePurchase: (purchase: PurchaseProposal) => void;
}

/** Action Workbench for reviewing, approving, dispatching, receiving, and recovering transfer/purchase proposals. */
export function ActionWorkbenchScreen({
  analysis,
  role,
  activeTransfers,
  completedTransfers,
  activePurchases,
  completedPurchases,
  facilityMap,
  productMap,
  onTransferAction,
  onPurchaseAction,
  onRecalculateTransfer,
  onRecalculatePurchase,
}: ActionWorkbenchScreenProps) {
  return (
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

      <div className="hidden border-b pb-3 print:block">
        <BrandLogo variant="full" surface="light" height={28} />
        <p className="mt-1 text-xs">
          Simulated Network Proposal Sheet — As-of {analysis.ledger.asOfDate} (Rev{" "}
          {analysis.revision})
        </p>
      </div>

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
                  {productMap.get(b.productId)?.genericName ?? b.productId} ({b.uncoveredNeedUnits}{" "}
                  units uncovered)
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

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">
          Active &amp; Draft Redistribution Proposals ({activeTransfers.length})
        </h2>
        {activeTransfers.length === 0 ? (
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--text-secondary)]">
            No active or draft transfer proposals for the current scenario state.
          </div>
        ) : (
          activeTransfers.map((t) => {
            const prod = productMap.get(t.productId);
            return (
              <div
                key={t.id}
                className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-all font-mono-tabular font-semibold">{t.id}</span>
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
                      <span className="font-mono-tabular">{t.expectedArrivalDate}</span> · Transport{" "}
                      {formatInrFromPaise(t.transportCostPaise)}
                    </p>
                  </div>

                  <div className="no-print flex flex-wrap gap-1.5">
                    {t.status === "draft" && (
                      <>
                        <button
                          type="button"
                          disabled={!canRolePerformAction(role, "approve_transfer")}
                          onClick={() => onTransferAction(t, "approve_transfer")}
                          className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40"
                        >
                          Approve (Reserve)
                        </button>
                        <button
                          type="button"
                          disabled={!canRolePerformAction(role, "reject_transfer")}
                          onClick={() => onTransferAction(t, "reject_transfer")}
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
                          onClick={() => onTransferAction(t, "dispatch_transfer")}
                          className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40"
                        >
                          Dispatch Shipment
                        </button>
                        <button
                          type="button"
                          disabled={!canRolePerformAction(role, "cancel_transfer")}
                          onClick={() => onTransferAction(t, "cancel_transfer")}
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
                        onClick={() => onTransferAction(t, "receive_transfer")}
                        className="rounded bg-[var(--btn-ok-bg)] px-2.5 py-1 font-semibold text-[var(--btn-ok-fg)] disabled:opacity-40"
                      >
                        Confirm Receipt
                      </button>
                    )}
                    {t.status === "needs_recalculation" && (
                      <>
                        <button
                          type="button"
                          onClick={() => onRecalculateTransfer(t)}
                          className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
                        >
                          Recalculate
                        </button>
                        <button
                          type="button"
                          disabled={!canRolePerformAction(role, "cancel_transfer")}
                          onClick={() => onTransferAction(t, "cancel_transfer")}
                          className="rounded border border-[var(--border-default)] px-2.5 py-1 disabled:opacity-40"
                        >
                          Cancel
                        </button>
                      </>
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

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            Procurement Recommendations ({activePurchases.length})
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

        {activePurchases.slice(0, 12).map((p) => {
          const prod = productMap.get(p.productId);
          return (
            <div
              key={p.id}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-mono-tabular font-semibold">{p.id}</span>
                    <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono-tabular font-semibold uppercase">
                      {p.status}
                    </span>
                    {p.blockedByBudget && (
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--status-crit)]">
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
                      onClick={() => onPurchaseAction(p, "approve_purchase")}
                      className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40"
                    >
                      Approve
                    </button>
                  )}
                  {p.status === "approved" && (
                    <button
                      type="button"
                      disabled={!canRolePerformAction(role, "place_purchase")}
                      onClick={() => onPurchaseAction(p, "place_purchase")}
                      className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40"
                    >
                      Place (Simulated)
                    </button>
                  )}
                  {p.status === "placed" && (
                    <button
                      type="button"
                      disabled={!canRolePerformAction(role, "receive_purchase")}
                      onClick={() => onPurchaseAction(p, "receive_purchase")}
                      className="rounded bg-[var(--btn-ok-bg)] px-2.5 py-1 font-semibold text-[var(--btn-ok-fg)] disabled:opacity-40"
                    >
                      Receive Order
                    </button>
                  )}
                  {p.status === "needs_recalculation" && (
                    <>
                      <button
                        type="button"
                        onClick={() => onRecalculatePurchase(p)}
                        className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
                      >
                        Recalculate
                      </button>
                      <button
                        type="button"
                        disabled={!canRolePerformAction(role, "cancel_purchase")}
                        onClick={() => onPurchaseAction(p, "cancel_purchase")}
                        className="rounded border border-[var(--border-default)] px-2.5 py-1 disabled:opacity-40"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {(completedTransfers.length > 0 || completedPurchases.length > 0) && (
        <section className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
          <h2 className="text-sm font-semibold">
            Completed &amp; Closed Workflow History ({completedTransfers.length + completedPurchases.length})
          </h2>
          <div className="mt-2 space-y-1.5 text-xs">
            {completedTransfers.map((t) => {
              const prod = productMap.get(t.productId);
              return (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                >
                  <span>
                    <strong className="font-mono-tabular">{t.id}</strong> ({t.donorFacilityId} →{" "}
                    {t.recipientFacilityId}, {t.quantity} {prod?.baseUnit ?? "units"})
                  </span>
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono-tabular font-semibold uppercase">
                    {t.status}
                  </span>
                </div>
              );
            })}
            {completedPurchases.map((p) => {
              const prod = productMap.get(p.productId);
              return (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                >
                  <span>
                    <strong className="font-mono-tabular">{p.id}</strong> ({p.facilityId},{" "}
                    {p.quantity} {prod?.baseUnit ?? "units"})
                  </span>
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono-tabular font-semibold uppercase">
                    {p.status}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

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
  );
}
