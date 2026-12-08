import { buildSeededScenario } from "@/lib/data/seed";
import { forecastFacilityProduct } from "@/lib/forecasting/forecaster";
import { addDays } from "@/lib/inventory/date";
import {
  advanceLedgerDays,
  getFacilityProductStockSummary,
  stepLedgerOneDay,
  verifyConservationInvariant,
} from "@/lib/inventory/ledger";
import {
  revalidateEditedTransferProposal,
  transitionPurchaseProposal,
  transitionTransferProposal,
} from "@/lib/inventory/workflow";
import { buildRedistributionPlan } from "@/lib/planning/redistribution";
import { buildProcurementPlan } from "@/lib/planning/procurement";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import type { ScenarioSpec } from "@/types/domain";

const baseChallengeSpec: ScenarioSpec = {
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

describe("MediRadar Core Engines (Phase 2 & 3)", () => {
  test("reproduces exact challenge example stock table and ~4-day Facility A Medicine X cover", () => {
    const res = runSupplyAnalysis(baseChallengeSpec);

    const stockAt = (facId: string, prodId: string) =>
      getFacilityProductStockSummary(res.ledger, facId, prodId).usableOnHand;

    expect(stockAt("FAC-A", "MED-X")).toBe(5);
    expect(stockAt("FAC-B", "MED-X")).toBe(100);
    expect(stockAt("FAC-C", "MED-X")).toBe(20);

    expect(stockAt("FAC-A", "MED-Y")).toBe(80);
    expect(stockAt("FAC-B", "MED-Y")).toBe(10);
    expect(stockAt("FAC-C", "MED-Y")).toBe(15);

    expect(stockAt("FAC-A", "MED-Z")).toBe(20);
    expect(stockAt("FAC-B", "MED-Z")).toBe(15);
    expect(stockAt("FAC-C", "MED-Z")).toBe(120);

    const riskAX = res.risks.find((r) => r.facilityId === "FAC-A" && r.productId === "MED-X");
    expect(riskAX).toBeDefined();
    expect(riskAX!.expectedCoverDays).not.toBeNull();
    expect(riskAX!.expectedCoverDays!).toBeGreaterThanOrEqual(3.0);
    expect(riskAX!.expectedCoverDays!).toBeLessThanOrEqual(5.0);

    // Facility B has an expiring Medicine X batch
    const riskBX = res.risks.find((r) => r.facilityId === "FAC-B" && r.productId === "MED-X");
    expect(riskBX).toBeDefined();
    expect(riskBX!.expectedExpiringUnits).toBeGreaterThan(0);

    // Feasible transfer from Facility B to Facility A
    const trf = res.transferProposals.find(
      (t) =>
        t.donorFacilityId === "FAC-B" &&
        t.recipientFacilityId === "FAC-A" &&
        t.productId === "MED-X"
    );
    expect(trf).toBeDefined();
    expect(trf!.quantity % 5).toBe(0); // whole pack units
    expect(trf!.projectedAfterShortageUnits).toBeLessThan(trf!.projectedBeforeShortageUnits);
  });

  test("infeasible case blocks unsuitable transfers and explains constraints", () => {
    const res = runSupplyAnalysis({
      ...baseChallengeSpec,
      scenarioId: "infeasible_case",
    });

    expect(res.transferProposals).toHaveLength(0);
    expect(res.blockedNeeds.length).toBeGreaterThan(0);
    const blockedAX = res.blockedNeeds.find(
      (b) => b.recipientFacilityId === "FAC-A" && b.productId === "MED-X"
    );
    expect(blockedAX).toBeDefined();
    expect(blockedAX!.reasons.length).toBeGreaterThan(0);
  });

  test("ledger conservation invariant holds and advancing 7 days equals 7 one-day advances", () => {
    const seeded = buildSeededScenario("district_network");
    const getDemand = (d: string) => seeded.latentFutureDemand[d] ?? {};

    const sevenAtOnce = advanceLedgerDays(seeded.initialLedger, 7, getDemand);

    let stepByStep = seeded.initialLedger;
    for (let i = 1; i <= 7; i++) {
      const nextDate = addDays(seeded.initialLedger.asOfDate, i);
      stepByStep = stepLedgerOneDay(stepByStep, getDemand(nextDate));
    }

    expect(sevenAtOnce.asOfDate).toBe(stepByStep.asOfDate);
    expect(sevenAtOnce.batches).toEqual(stepByStep.batches);
    expect(sevenAtOnce.events).toEqual(stepByStep.events);
    expect(sevenAtOnce.unmetDemandByFacilityProduct).toEqual(
      stepByStep.unmetDemandByFacilityProduct
    );

    const check = verifyConservationInvariant(sevenAtOnce, seeded.products);
    expect(check.valid).toBe(true);
    expect(check.violations).toHaveLength(0);
  });

  test("workflow enforces role matrix, reservations, idempotency, and staleness", () => {
    const res = runSupplyAnalysis(baseChallengeSpec);
    const trf = res.transferProposals[0]!;

    // Store manager cannot approve transfers
    const unauth = transitionTransferProposal({
      state: res.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(unauth.ok).toBe(false);

    // Pharmacist approves -> creates reservation, physical stock unchanged
    const approved = transitionTransferProposal({
      state: res.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(approved.ok).toBe(true);
    expect(approved.proposal?.status).toBe("approved");
    expect(approved.state.reservations.some((r) => r.proposalId === trf.id && r.status === "active")).toBe(true);

    const donorSummaryAfterApprove = getFacilityProductStockSummary(
      approved.state,
      trf.donorFacilityId,
      trf.productId
    );
    expect(donorSummaryAfterApprove.reservedUnits).toBe(trf.quantity);
    expect(donorSummaryAfterApprove.availableToPromise).toBe(
      donorSummaryAfterApprove.usableOnHand - trf.quantity
    );

    // Store manager dispatches -> moves to inTransit
    const dispatched = transitionTransferProposal({
      state: approved.state,
      proposal: approved.proposal!,
      action: "dispatch_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(dispatched.ok).toBe(true);
    expect(dispatched.proposal?.status).toBe("dispatched");
    expect(dispatched.state.inTransit.length).toBe(1);

    // Conservation still holds while in transit!
    const invInTransit = verifyConservationInvariant(dispatched.state, res.products);
    expect(invInTransit.valid).toBe(true);

    // Duplicate dispatch is rejected
    const dupDispatch = transitionTransferProposal({
      state: dispatched.state,
      proposal: approved.proposal!,
      action: "dispatch_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(dupDispatch.ok).toBe(false);

    // Pharmacist receives -> closes inTransit and adds batch at recipient
    const received = transitionTransferProposal({
      state: dispatched.state,
      proposal: dispatched.proposal!,
      action: "receive_transfer",
      role: "pharmacist",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(received.ok).toBe(true);
    expect(received.proposal?.status).toBe("received");
    expect(received.state.inTransit.length).toBe(0);

    const invAfterReceive = verifyConservationInvariant(received.state, res.products);
    expect(invAfterReceive.valid).toBe(true);

    // Stale proposal check
    const stale = transitionTransferProposal({
      state: { ...res.ledger, revision: res.ledger.revision + 5 },
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(stale.ok).toBe(false);
    expect(stale.proposal?.status).toBe("needs_recalculation");
  });

  test("forecaster never leaks future records beyond asOfDate", () => {
    const seeded = buildSeededScenario("district_network");
    const earlyDate = addDays(seeded.spec.asOfDate, -10);
    const recordsOnlyBefore = seeded.consumptionHistory.filter((r) => r.date <= earlyDate);

    const f1 = forecastFacilityProduct({
      records: seeded.consumptionHistory,
      facilityId: "FAC-DH1",
      productId: "SKU-PARA-500",
      asOfDate: earlyDate,
      horizonDays: 14,
    });
    const f2 = forecastFacilityProduct({
      records: recordsOnlyBefore,
      facilityId: "FAC-DH1",
      productId: "SKU-PARA-500",
      asOfDate: earlyDate,
      horizonDays: 14,
    });

    expect(f1.meanDailyDemand).toBe(f2.meanDailyDemand);
    expect(f1.points).toEqual(f2.points);
  });

  test("procurement enforces pack rounding and budget cap", () => {
    const res = runSupplyAnalysis({
      ...baseChallengeSpec,
      scenarioId: "district_network",
      budgetLimitPaise: 10000, // very tight budget INR 100
    });

    expect(res.purchaseProposals.some((p) => p.blockedByBudget)).toBe(true);
    expect(res.summary.totalProcurementCostPaise).toBeLessThanOrEqual(10000);
  });

  test("cancellation releases reservation; dispatched shipment cannot be cancelled; expiry write-off is idempotent", () => {
    const res = runSupplyAnalysis(baseChallengeSpec);
    const trf = res.transferProposals[0]!;

    const approved = transitionTransferProposal({
      state: res.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(approved.ok).toBe(true);

    // Cancel after approval -> releases reservation, donor ATP restored
    const cancelled = transitionTransferProposal({
      state: approved.state,
      proposal: approved.proposal!,
      action: "cancel_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.proposal?.status).toBe("cancelled");
    expect(
      getFacilityProductStockSummary(cancelled.state, trf.donorFacilityId, trf.productId)
        .reservedUnits
    ).toBe(0);

    // Dispatched shipment cannot be cancelled
    const dispatched = transitionTransferProposal({
      state: approved.state,
      proposal: approved.proposal!,
      action: "dispatch_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(dispatched.ok).toBe(true);

    const cancelDispatched = transitionTransferProposal({
      state: dispatched.state,
      proposal: dispatched.proposal!,
      action: "cancel_transfer",
      role: "district_officer",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(cancelDispatched.ok).toBe(false);

    // Advance 30 days so near-expiry batch BX-B1-EXP (22d) expires; verify conservation & idempotency
    const after30 = advanceLedgerDays(res.ledger, 30, () => ({}));
    const expEvents = after30.events.filter(
      (e) => e.type === "expiry_writeoff" && e.batchId === "BX-B1-EXP"
    );
    expect(expEvents).toHaveLength(1);
    expect(verifyConservationInvariant(after30, res.products).valid).toBe(true);
  });

  test("post-approval cold-chain excursion blocks dispatch and quantity edits revalidate constraints", () => {
    const res = runSupplyAnalysis(baseChallengeSpec);
    const trf = res.transferProposals[0]!;

    // Quantity edit: reject non-pack multiple & excessive quantity
    const badPack = revalidateEditedTransferProposal({
      state: res.ledger,
      proposal: trf,
      newQuantity: 7,
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(badPack.ok).toBe(false);
    expect(badPack.proposal.status).toBe("needs_recalculation");

    const validEdit = revalidateEditedTransferProposal({
      state: res.ledger,
      proposal: trf,
      newQuantity: 15,
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(validEdit.ok).toBe(true);
    expect(validEdit.proposal.packs).toBe(3);

    // Approve, then introduce cold-chain excursion on donor batch
    const approved = transitionTransferProposal({
      state: res.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(approved.ok).toBe(true);

    const excursionState = {
      ...approved.state,
      batches: approved.state.batches.map((b) =>
        b.id === trf.batchId ? { ...b, status: "temp_excursion_blocked" as const } : b
      ),
    };
    const blockedDispatch = transitionTransferProposal({
      state: excursionState,
      proposal: approved.proposal!,
      action: "dispatch_transfer",
      role: "store_manager",
      facilities: res.facilities,
      products: res.products,
      routes: res.routes,
    });
    expect(blockedDispatch.ok).toBe(false);
    expect(blockedDispatch.proposal?.status).toBe("needs_recalculation");
  });

  test("planner never double-promises donor batch across multiple recipients and procurement avoids double-counting", () => {
    const res = runSupplyAnalysis(baseChallengeSpec);
    // Sum of all proposed transfers from BX-B1-EXP must not exceed batch ATP (30)
    const allocatedFromB1 = res.transferProposals
      .filter((t) => t.batchId === "BX-B1-EXP")
      .reduce((s, t) => s + t.quantity, 0);
    expect(allocatedFromB1).toBeLessThanOrEqual(30);

    // Build procurement after approving & placing a purchase order -> no double-counting
    const pur = res.purchaseProposals[0];
    if (pur && pur.quantity > 0) {
      const app = transitionPurchaseProposal({
        state: res.ledger,
        purchase: pur,
        action: "approve_purchase",
        role: "pharmacist",
        products: res.products,
      });
      expect(app.ok).toBe(true);
      const placed = transitionPurchaseProposal({
        state: app.state,
        purchase: app.purchase!,
        action: "place_purchase",
        role: "district_officer",
        products: res.products,
      });
      expect(placed.ok).toBe(true);

      const forecastMap = new Map(
        res.forecasts.map((f) => [`${f.facilityId}::${f.productId}`, f])
      );
      const riskMap = new Map(
        res.risks.map((r) => [`${r.facilityId}::${r.productId}`, r])
      );
      const nextProc = buildProcurementPlan({
        state: placed.state,
        products: res.products,
        forecasts: forecastMap,
        risks: riskMap,
        transferProposals: res.transferProposals,
        budgetLimitPaise: baseChallengeSpec.budgetLimitPaise,
      });
      const sameItem = nextProc.proposals.find(
        (p) => p.facilityId === pur.facilityId && p.productId === pur.productId
      );
      // Placed order now covers that need, so it shouldn't re-order the same quantity
      expect(sameItem?.quantity ?? 0).toBeLessThan(pur.quantity);
    }

    // Verify buildRedistributionPlan respects tight route capacity
    const forecastMap = new Map(
      res.forecasts.map((f) => [`${f.facilityId}::${f.productId}`, f])
    );
    const riskMap = new Map(
      res.risks.map((r) => [`${r.facilityId}::${r.productId}`, r])
    );
    const tightRoutes = res.routes.map((r) => ({ ...r, maxVolumeLiters: 0.05, maxWeightKg: 0.05 }));
    const blockedByCap = buildRedistributionPlan({
      state: res.ledger,
      facilities: res.facilities,
      products: res.products,
      routes: tightRoutes,
      forecasts: forecastMap,
      risks: riskMap,
      horizonDays: 30,
      simulationPaths: 50,
      seed: 202604,
    });
    expect(blockedByCap.proposals).toHaveLength(0);
  });

  test("C1: supplier-delay preview after workflow approval shifts PO-EXT-101 to 2026-12-23 without mutating ledger or compounding", () => {
    const base = runSupplyAnalysis(baseChallengeSpec);
    const poBase = base.ledger.supplierOrders.find((o) => o.id === "PO-EXT-101");
    expect(poBase?.expectedArrivalDate).toBe("2026-12-16");

    // Approve transfer to produce updated workspace ledger
    const trf = base.transferProposals[0]!;
    const approved = transitionTransferProposal({
      state: base.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    expect(approved.ok).toBe(true);

    // 7-day delay preview on updated ledger
    const preview7 = runSupplyAnalysis(
      { ...baseChallengeSpec, supplierDelayDays: 7 },
      approved.state
    );
    expect(
      preview7.ledger.supplierOrders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate
    ).toBe("2026-12-23");
    expect(preview7.ledger.reservations.some((r) => r.status === "active")).toBe(true);

    // Repeated 7-day delay preview must NOT compound to 2026-12-30
    const repeated7 = runSupplyAnalysis(
      { ...baseChallengeSpec, supplierDelayDays: 7 },
      preview7.ledger
    );
    expect(
      repeated7.ledger.supplierOrders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate
    ).toBe("2026-12-23");

    // Zero-delay preview returns to 2026-12-16
    const zeroDelay = runSupplyAnalysis(
      { ...baseChallengeSpec, supplierDelayDays: 0 },
      preview7.ledger
    );
    expect(
      zeroDelay.ledger.supplierOrders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate
    ).toBe("2026-12-16");

    // Actual approved ledger remains untouched at 2026-12-16
    expect(
      approved.state.supplierOrders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate
    ).toBe("2026-12-16");
  });
});
