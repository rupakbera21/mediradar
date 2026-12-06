"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  DemoRole,
  PurchaseProposal,
  ScenarioSpec,
  TransferProposal,
} from "@/types/domain";
import type { LedgerState } from "@/lib/inventory/ledger";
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

export function computeWorkspaceContextKey(params: {
  spec: ScenarioSpec;
  revision: number;
  asOfDate: string;
  committedTransferCount: number;
  committedPurchaseCount: number;
}): string {
  const { spec, revision, asOfDate, committedTransferCount, committedPurchaseCount } = params;
  return JSON.stringify({
    scenarioId: spec.scenarioId,
    asOfDate,
    revision,
    demandMultiplier: spec.demandMultiplier,
    supplierDelayDays: spec.supplierDelayDays,
    closedRouteIds: spec.closedRouteIds,
    budgetLimitPaise: spec.budgetLimitPaise,
    committedTransferCount,
    committedPurchaseCount,
  });
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx === -1) return [item, ...list];
  const next = [...list];
  next[idx] = item;
  return next;
}

export function useWorkspace() {
  const [spec, setSpec] = useState<ScenarioSpec>(DEFAULT_SCENARIO_SPEC);
  const [customLedger, setCustomLedger] = useState<LedgerState | undefined>(undefined);
  const [committedTransfers, setCommittedTransfers] = useState<TransferProposal[]>([]);
  const [committedPurchases, setCommittedPurchases] = useState<PurchaseProposal[]>([]);
  const [role, setRole] = useState<DemoRole>("pharmacist");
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

  // Separate committed workflow records from freshly generated planner drafts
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
      // Avoid proposing a duplicate draft for an already active (approved/dispatched) batch transfer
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
        revision: analysis.revision,
        asOfDate: analysis.ledger.asOfDate,
        committedTransferCount: committedTransfers.length,
        committedPurchaseCount: committedPurchases.length,
      }),
    [
      spec,
      analysis.revision,
      analysis.ledger.asOfDate,
      committedTransfers.length,
      committedPurchases.length,
    ]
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
    // Mark any draft/approved pending proposals as needing recalculation when scenario assumptions change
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

    // Retain any state mutation returned even when ok: false (e.g. releasing a reservation on ineligible batch)
    if (res.state !== analysis.ledger) {
      setCustomLedger(res.state);
    }
    if (res.proposal) {
      setCommittedTransfers((prev) => upsertById(prev, res.proposal!));
    }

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
    handleTransferAction,
    handlePurchaseAction,
  };
}
