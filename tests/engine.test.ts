import { buildSeededScenario } from "@/lib/data/seed";
import { forecastFacilityProduct } from "@/lib/forecasting/forecaster";
import { addDays } from "@/lib/inventory/date";
import {
  advanceLedgerDays,
  getFacilityProductStockSummary,
  stepLedgerOneDay,
  verifyConservationInvariant,
} from "@/lib/inventory/ledger";
import { transitionTransferProposal } from "@/lib/inventory/workflow";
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
});
