"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  DemoRole,
  PurchaseProposal,
  ScenarioSpec,
  TransferProposal,
} from "@/types/domain";
import { cloneLedgerState, type LedgerState } from "@/lib/inventory/ledger";
import {
  transitionPurchaseProposal,
  transitionTransferProposal,
} from "@/lib/inventory/workflow";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";
import {
  clearWorkspaceStorage,
  loadWorkspaceFromStorage,
  saveWorkspaceToStorage,
} from "./persistence";

export const DEFAULT_SCENARIO_SPEC: ScenarioSpec = {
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

/**
 * Computes a complete semantic context identity covering all ScenarioSpec fields,
 * ledger snapshot state, committed workflow records, and monotonic generation.
 */
export function computeWorkspaceContextKey(params: {
  spec: ScenarioSpec;
  ledger: LedgerState;
  committedTransfers: TransferProposal[];
  committedPurchases: PurchaseProposal[];
  generation?: number;
}): string {
  const { spec, ledger, committedTransfers, committedPurchases, generation = 0 } = params;
  return JSON.stringify({
    generation,
    spec: {
      scenarioId: spec.scenarioId,
      asOfDate: spec.asOfDate,
      demandMultiplier: spec.demandMultiplier,
      supplierDelayDays: spec.supplierDelayDays,
      targetFacilityIds: [...spec.targetFacilityIds].sort(),
      targetProductIds: [...spec.targetProductIds].sort(),
      closedRouteIds: [...spec.closedRouteIds].sort(),
      coldChainExcursionBatchIds: [...spec.coldChainExcursionBatchIds].sort(),
      horizonDays: spec.horizonDays,
      simulationPaths: spec.simulationPaths,
      budgetLimitPaise: spec.budgetLimitPaise,
      seed: spec.seed,
    },
    ledger: {
      asOfDate: ledger.asOfDate,
      revision: ledger.revision,
      batches: ledger.batches.map((b) => `${b.id}:${b.status}:${b.quantity}`),
      reservations: ledger.reservations.map((r) => `${r.id}:${r.status}:${r.quantity}`),
      inTransit: ledger.inTransit.map((t) => `${t.id}:${t.quantity}`),
      supplierOrders: ledger.supplierOrders.map((o) => `${o.id}:${o.status}:${o.quantity}`),
    },
    committedTransfers: committedTransfers.map((t) => `${t.id}:${t.status}:${t.quantity}`),
    committedPurchases: committedPurchases.map((p) => `${p.id}:${p.status}:${p.quantity}`),
  });
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx === -1) return [item, ...list];
  const next = [...list];
  next[idx] = item;
  return next;
}

/**
 * Shared client workspace state hook managing scenario presets, local demo role authorization,
 * committed transfer/purchase lifecycles, and persistent storage recovery.
 */
export function useWorkspace() {
  const [spec, setSpec] = useState<ScenarioSpec>(DEFAULT_SCENARIO_SPEC);
  const [customLedger, setCustomLedger] = useState<LedgerState | undefined>(undefined);
  const [committedTransfers, setCommittedTransfers] = useState<TransferProposal[]>([]);
  const [committedPurchases, setCommittedPurchases] = useState<PurchaseProposal[]>([]);
  const [role, setRole] = useState<DemoRole>("pharmacist");
  const [generation, setGeneration] = useState(0);
  const [workflowNotice, setWorkflowNotice] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const loaded = loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC);
    setSpec(loaded.spec);
    setRole(loaded.role);
    setCustomLedger(loaded.ledger);
    setCommittedTransfers(loaded.committedTransfers);
    setCommittedPurchases(loaded.committedPurchases);
    if (loaded.recoveredFromCorrupt) {
      setWorkflowNotice({
        type: "err",
        text: "Recovered safely from corrupted saved workspace data.",
      });
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    saveWorkspaceToStorage({
      version: 1,
      spec,
      role,
      ledger: customLedger,
      committedTransfers,
      committedPurchases,
    });
  }, [hydrated, spec, role, customLedger, committedTransfers, committedPurchases]);

  const analysis: EngineAnalysisResult = useMemo(() => {
    return runSupplyAnalysis(spec, customLedger);
  }, [spec, customLedger]);

  const { activeTransfers, completedTransfers } = useMemo(() => {
    const committedById = new Map(committedTransfers.map((t) => [t.id, t]));
    const active: TransferProposal[] = [];
    const completed: TransferProposal[] = [];

    for (const t of committedTransfers) {
      if (t.status === "received" || t.status === "rejected" || t.status === "cancelled") {
        completed.push(t);
      } else {
        active.push(t);
      }
    }

    for (const draft of analysis.transferProposals) {
      if (committedById.has(draft.id)) continue;
      const hasActiveSameBatch = active.some(
        (a) =>
          (a.status === "approved" || a.status === "dispatched") &&
          a.batchId === draft.batchId &&
          a.recipientFacilityId === draft.recipientFacilityId
      );
      if (!hasActiveSameBatch) {
        active.push(draft);
      }
    }

    return { activeTransfers: active, completedTransfers: completed };
  }, [analysis.transferProposals, committedTransfers]);

  const { activePurchases, completedPurchases } = useMemo(() => {
    const committedById = new Map(committedPurchases.map((p) => [p.id, p]));
    const active: PurchaseProposal[] = [];
    const completed: PurchaseProposal[] = [];

    for (const p of committedPurchases) {
      if (p.status === "received" || p.status === "rejected" || p.status === "cancelled") {
        completed.push(p);
      } else {
        active.push(p);
      }
    }

    for (const draft of analysis.purchaseProposals) {
      if (committedById.has(draft.id)) continue;
      active.push(draft);
    }

    return { activePurchases: active, completedPurchases: completed };
  }, [analysis.purchaseProposals, committedPurchases]);

  const contextKey = useMemo(
    () =>
      computeWorkspaceContextKey({
        spec,
        ledger: analysis.ledger,
        committedTransfers,
        committedPurchases,
        generation,
      }),
    [spec, analysis.ledger, committedTransfers, committedPurchases, generation]
  );

  function switchScenarioPreset(scenarioId: ScenarioSpec["scenarioId"]) {
    const nextSpec: ScenarioSpec = {
      ...DEFAULT_SCENARIO_SPEC,
      scenarioId,
      budgetLimitPaise: scenarioId === "district_network" ? 50000000 : 25000000,
    };
    setSpec(nextSpec);
    setCustomLedger(undefined);
    setCommittedTransfers([]);
    setCommittedPurchases([]);
    setGeneration((g) => g + 1);
    setWorkflowNotice(null);
  }

  function resetWorkspace() {
    clearWorkspaceStorage();
    switchScenarioPreset(spec.scenarioId);
    setWorkflowNotice({ type: "ok", text: "Workspace reset to clean seeded snapshot." });
  }

  function applyScenarioPatch(patch: Partial<ScenarioSpec>, message?: string) {
    setSpec((prev) => ({
      ...prev,
      ...patch,
    }));
    setGeneration((g) => g + 1);

    // Release active reservations for any approved transfers invalidated by scenario change
    const approvedIds = new Set(
      committedTransfers.filter((t) => t.status === "approved").map((t) => t.id)
    );
    if (approvedIds.size > 0) {
      const nextLedger = cloneLedgerState(analysis.ledger);
      const beforeRev = nextLedger.revision;
      const releasedBatches: string[] = [];
      for (const r of nextLedger.reservations) {
        if (approvedIds.has(r.proposalId) && r.status === "active") {
          r.status = "released";
          releasedBatches.push(r.batchId);
        }
      }
      nextLedger.revision += 1;
      nextLedger.auditEvents.unshift({
        id: `AUD-${nextLedger.asOfDate}-${nextLedger.auditEvents.length + 1}`,
        timestampDate: nextLedger.asOfDate,
        role,
        action: "invalidate_on_scenario_change",
        beforeRevision: beforeRev,
        afterRevision: nextLedger.revision,
        affectedBatchIds: releasedBatches,
        reason: "Scenario change released pending approval reservations; proposals marked needs_recalculation.",
      });
      setCustomLedger(nextLedger);
    }

    setCommittedTransfers((prev) =>
      prev.map((t) =>
        t.status === "approved" ? { ...t, status: "needs_recalculation" } : t
      )
    );
    setCommittedPurchases((prev) =>
      prev.map((p) =>
        p.status === "approved" ? { ...p, status: "needs_recalculation" } : p
      )
    );

    if (message) {
      setWorkflowNotice({ type: "ok", text: message });
    }
  }

  function handleRecalculateTransfer(proposal: TransferProposal) {
    setCommittedTransfers((prev) => prev.filter((t) => t.id !== proposal.id));
    setGeneration((g) => g + 1);
    setWorkflowNotice({
      type: "ok",
      text: `Recalculated ${proposal.id} against current scenario and ledger revision ${analysis.revision}.`,
    });
  }

  function handleRecalculatePurchase(purchase: PurchaseProposal) {
    setCommittedPurchases((prev) => prev.filter((p) => p.id !== purchase.id));
    setGeneration((g) => g + 1);
    setWorkflowNotice({
      type: "ok",
      text: `Recalculated ${purchase.id} against current scenario and ledger revision ${analysis.revision}.`,
    });
  }

  function handleTransferAction(
    proposal: TransferProposal,
    action:
      | "approve_transfer"
      | "reject_transfer"
      | "dispatch_transfer"
      | "receive_transfer"
      | "cancel_transfer"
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

    if (res.state !== analysis.ledger) {
      setCustomLedger(res.state);
    }
    if (res.proposal) {
      setCommittedTransfers((prev) => upsertById(prev, res.proposal!));
    }
    setGeneration((g) => g + 1);

    if (!res.ok) {
      setWorkflowNotice({ type: "err", text: res.error ?? "Action rejected" });
      return;
    }

    setWorkflowNotice({
      type: "ok",
      text: `${action.replace("_", " ")} succeeded (${role}) — ledger rev ${res.state.revision}.`,
    });
  }

  function handlePurchaseAction(
    purchase: PurchaseProposal,
    action:
      | "approve_purchase"
      | "place_purchase"
      | "receive_purchase"
      | "reject_purchase"
      | "cancel_purchase"
  ) {
    const res = transitionPurchaseProposal({
      state: analysis.ledger,
      purchase,
      action,
      role,
      products: analysis.products,
    });

    if (res.state !== analysis.ledger) {
      setCustomLedger(res.state);
    }
    if (res.purchase) {
      setCommittedPurchases((prev) => upsertById(prev, res.purchase!));
    }
    setGeneration((g) => g + 1);

    if (!res.ok) {
      setWorkflowNotice({ type: "err", text: res.error ?? "Purchase action rejected" });
      return;
    }

    setWorkflowNotice({
      type: "ok",
      text: `${action.replace("_", " ")} succeeded (${role}) — ledger rev ${res.state.revision}.`,
    });
  }

  return {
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
  };
}
